"""Deterministic STEP -> 2D Orthographic Permit & Fabrication Sheet Exporter (DXF / PDF / SVG)."""

from __future__ import annotations

import datetime
import math
import textwrap
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from xml.etree import ElementTree as ET

import ezdxf
from ezdxf import units as dxf_units
from ezdxf.addons.drawing import Frontend, RenderContext, layout, svg
from ezdxf.addons.drawing.backend import Backend, BkPath2d, BkPoints2d, ImageData
from ezdxf.addons.drawing.config import BackgroundPolicy, Configuration
from ezdxf.addons.drawing.properties import BackendProperties
from ezdxf.colors import RGB
from ezdxf.document import Drawing
from ezdxf.entities import Text
from ezdxf.enums import TextEntityAlignment
from ezdxf.layouts import Modelspace
from ezdxf.math import BoundingBox2d, Vec2
from ezdxf.path import Command
from OCP.Bnd import Bnd_Box
from OCP.BRepAdaptor import BRepAdaptor_Curve
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepLib import BRepLib
from OCP.GCPnts import GCPnts_QuasiUniformDeflection
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt
from OCP.HLRAlgo import HLRAlgo_Projector
from OCP.HLRBRep import HLRBRep_Algo, HLRBRep_HLRToShape
from OCP.TopAbs import TopAbs_EDGE
from OCP.TopExp import TopExp_Explorer
from OCP.TopoDS import TopoDS, TopoDS_Shape
from reportlab.lib.colors import HexColor
from reportlab.lib.units import mm as RL_MM
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.pdfgen import canvas as rl_canvas

from .cad_engine import PartRecord, _compound_from_parts, load_step_parts
from .materials import get_material


PAPER_SIZES_MM: dict[str, tuple[float, float]] = {
    "A3": (420.0, 297.0),
    "A2": (594.0, 420.0),
    "A1": (841.0, 594.0),
    "ANSI_C": (558.8, 431.8),
    "ANSI_D": (863.6, 558.8),
}

STANDARD_SCALES = [1.0, 2.0, 2.5, 4.0, 5.0, 10.0, 15.0, 20.0, 25.0, 50.0, 100.0]
PAGE_VIEW_GAP_MM = 22.0
SCHEDULE_ROW_MM = 6.0
SCHEDULE_BASE_WIDTH_MM = 396.0  # A3 inside the 12 mm inset on both sides.
PLOT_PART_LIMIT = 8


@dataclass
class ProjectedView:
    name: str
    visible_polylines: list[list[tuple[float, float]]]
    hidden_polylines: list[list[tuple[float, float]]]
    min_x: float
    max_x: float
    min_y: float
    max_y: float

    @property
    def width(self) -> float:
        return max(0.0, self.max_x - self.min_x)

    @property
    def height(self) -> float:
        return max(0.0, self.max_y - self.min_y)


def _extract_polylines_from_compound(compound: TopoDS_Shape, deflection: float = 0.2) -> list[list[tuple[float, float]]]:
    if compound is None or compound.IsNull():
        return []
    polylines: list[list[tuple[float, float]]] = []
    seen_sigs: set[tuple[int, int, int, int, int]] = set()
    exp = TopExp_Explorer(compound, TopAbs_EDGE)
    while exp.More():
        edge = TopoDS.Edge_s(exp.Current())
        BRepLib.BuildCurve3d_s(edge)
        try:
            adaptor = BRepAdaptor_Curve(edge)
            algo = GCPnts_QuasiUniformDeflection(adaptor, deflection)
            if algo.IsDone() and algo.NbPoints() >= 2:
                pts: list[tuple[float, float]] = []
                for i in range(1, algo.NbPoints() + 1):
                    p = algo.Value(i)
                    pts.append((float(p.X()), float(p.Y())))
                # Deduplicate identical segments
                p0, p1 = pts[0], pts[-1]
                sig_a = (
                    round(p0[0] * 20),
                    round(p0[1] * 20),
                    round(p1[0] * 20),
                    round(p1[1] * 20),
                    len(pts),
                )
                sig_b = (
                    round(p1[0] * 20),
                    round(p1[1] * 20),
                    round(p0[0] * 20),
                    round(p0[1] * 20),
                    len(pts),
                )
                sig = min(sig_a, sig_b)
                if sig not in seen_sigs:
                    seen_sigs.add(sig)
                    polylines.append(pts)
        except Exception:
            pass
        exp.Next()
    return polylines


def project_hlr_view(shape: TopoDS_Shape, name: str, z_dir: tuple[float, float, float], x_dir: tuple[float, float, float]) -> ProjectedView:
    hlr = HLRBRep_Algo()
    hlr.Add(shape)
    ax2 = gp_Ax2(gp_Pnt(0.0, 0.0, 0.0), gp_Dir(*z_dir), gp_Dir(*x_dir))
    hlr.Projector(HLRAlgo_Projector(ax2))
    hlr.Update()
    hlr.Hide()

    h_shapes = HLRBRep_HLRToShape(hlr)
    visible: list[list[tuple[float, float]]] = []
    for comp in (h_shapes.VCompound(), h_shapes.OutLineVCompound()):
        visible.extend(_extract_polylines_from_compound(comp))

    hidden: list[list[tuple[float, float]]] = []
    for comp in (h_shapes.HCompound(), h_shapes.OutLineHCompound()):
        hidden.extend(_extract_polylines_from_compound(comp))

    all_pts = [pt for poly in (visible + hidden) for pt in poly]
    if all_pts:
        xs = [p[0] for p in all_pts]
        ys = [p[1] for p in all_pts]
        min_x, max_x = min(xs), max(xs)
        min_y, max_y = min(ys), max(ys)
    else:
        min_x = max_x = min_y = max_y = 0.0

    return ProjectedView(
        name=name,
        visible_polylines=visible,
        hidden_polylines=hidden,
        min_x=min_x,
        max_x=max_x,
        min_y=min_y,
        max_y=max_y,
    )


def _normalize_view_to_origin(view: ProjectedView) -> ProjectedView:
    ox, oy = view.min_x, view.min_y
    return ProjectedView(
        name=view.name,
        visible_polylines=[[(x - ox, y - oy) for x, y in poly] for poly in view.visible_polylines],
        hidden_polylines=[[(x - ox, y - oy) for x, y in poly] for poly in view.hidden_polylines],
        min_x=0.0,
        max_x=view.max_x - ox,
        min_y=0.0,
        max_y=view.max_y - oy,
    )


def _compute_views(shape: TopoDS_Shape, include_iso: bool = True) -> dict[str, ProjectedView]:
    # 3rd-angle orthographic axes:
    # Front (from -Y looking +Y): X_dir=(1,0,0), Z_dir=(0,-1,0) -> X right, Z up
    # Top (from +Z looking -Z):   X_dir=(1,0,0), Z_dir=(0,0,1)  -> X right, Y up
    # Side (from +X looking -X):  X_dir=(0,1,0), Z_dir=(1,0,0)  -> Y right, Z up
    front = _normalize_view_to_origin(project_hlr_view(shape, "FRONT", (0.0, -1.0, 0.0), (1.0, 0.0, 0.0)))
    top = _normalize_view_to_origin(project_hlr_view(shape, "TOP", (0.0, 0.0, 1.0), (1.0, 0.0, 0.0)))
    side = _normalize_view_to_origin(project_hlr_view(shape, "RIGHT", (1.0, 0.0, 0.0), (0.0, 1.0, 0.0)))
    views = {"front": front, "top": top, "side": side}
    if include_iso:
        iso = _normalize_view_to_origin(project_hlr_view(shape, "ISOMETRIC", (1.0, -1.0, 0.85), (1.0, 1.0, 0.0)))
        views["iso"] = iso
    return views


def _schedule_metadata(options: dict[str, Any]) -> dict[str, Any]:
    return {key: options[key] for key in ("partSchedule", "modelRevision") if key in options}


def _part_schedule(
    options: dict[str, Any],
    parts: list[PartRecord],
    applied_materials: dict[str, dict[str, Any]] | None,
) -> list[dict[str, Any]]:
    # A STEP round trip can regroup solids. Never join Studio rows to those solids.
    if "partSchedule" in options:
        return options["partSchedule"]

    applied = applied_materials or {}
    return [
        {
            "partId": p.part_id,
            "name": p.name,
            "finish": get_material(applied.get(f"part:{p.part_id}", {}).get("materialId", p.material_id)).name,
            "stock": None,
            "thicknessMm": None,
            "screws": {"mode": "unspecified"},
        }
        for p in parts
    ]


def _schedule_cells(row: dict[str, Any]) -> tuple[str, ...]:
    screws = row["screws"]
    if screws["mode"] == "specified":
        hardware = f"{screws['size']} x {screws['lengthMm']} mm / qty {screws['count']}"
    else:
        hardware = {"none": "None", "unspecified": "Unspecified"}[screws["mode"]]
    return (
        f"[{row['partId']}] {row['name']}",
        row["stock"] or "Unspecified",
        "Unspecified" if row["thicknessMm"] is None else f"{row['thicknessMm']} mm",
        hardware,
        row["finish"] or "Unspecified",
    )


def _add_schedule(
    msp: Modelspace, rows: list[dict[str, Any]], model_revision: str | None,
    x: float, bottom: float, width: float, *, model_space: bool = False,
) -> None:
    """Shared review table above the title block; DXF has room for all rows."""
    shown = rows if model_space else rows[:PLOT_PART_LIMIT]
    abbreviated = False
    scale = width / SCHEDULE_BASE_WIDTH_MM if model_space else 1.0
    pitch = SCHEDULE_ROW_MM * scale
    top = bottom + pitch * (len(shown) + 2)
    layer = {"layer": "TITLE_BLOCK"}

    def text(value: str, left: float, baseline: float, size: float, *, bold: bool = False) -> None:
        if model_space:
            # DXF TEXT height is cap height. FIT fixes the span even with font substitution.
            span = stringWidth(value, "Helvetica-Bold" if bold else "Courier", size)
            entity = msp.add_text(value, height=size * 0.73, dxfattribs=layer)
            entity.set_placement((left, baseline), (left + span, baseline), align=TextEntityAlignment.FIT)
        else:
            entity = msp.add_text(value, height=size, dxfattribs={
                "style": "PlotBold" if bold else "PlotMono", "insert": (left, baseline),
            })
            entity.rgb = RGB.from_hex("#0f172a" if bold else "#334155")

    columns = (
        ("PART ID / NAME", 0.20), ("STOCK MATERIAL", 0.25), ("THICKNESS", 0.09),
        ("SCREWS: SIZE x LENGTH / COUNT", 0.26), ("FINISH (VISUAL)", 0.20),
    )
    for i in range(len(shown) + 2):
        y = top - i * pitch
        msp.add_line((x, y), (x + width, y), dxfattribs=layer)
    left = x
    for column, (heading, fraction) in enumerate(columns):
        cell_width = width * fraction
        if column:
            msp.add_line((left, bottom), (left, top - pitch), dxfattribs=layer)
        text(heading, left + 2 * scale, top - 1.66 * pitch, 2.5 * scale, bold=True)
        left += cell_width

    # Fixed-pitch rows leave room for 40 stock and 24 screw-size characters on A3.
    size = 2.8 * scale
    advance = stringWidth("M", "Courier", size)
    for i, row in enumerate(shown):
        left = x
        for value, (_, fraction) in zip(_schedule_cells(row), columns, strict=True):
            # Mark substitutions too: PDF's base font cannot encode arbitrary Unicode.
            printable = "".join(c if c.isprintable() else "?" for c in value)
            printable = printable.encode("cp1252", "replace").decode("cp1252")
            capacity = int((width * fraction - 5 * scale) / advance)
            if len(printable) > capacity:
                printable = printable[:capacity - 3] + "..."
            abbreviated |= printable != value
            text(printable, left + 2 * scale, top - (i + 2.66) * pitch, size)
            left += width * fraction

    revision = model_revision[:8] if model_revision else "Unspecified"
    status = f"PART SCHEDULE  |  MODEL REV: {revision}  |  Shop review only. Hardware not modelled; fit unchecked."
    if abbreviated or len(shown) < len(rows):
        status += f"     PARTIAL ({len(shown)} of {len(rows)} parts)"
        if abbreviated:
            status += " - Some fields abbreviated"
        status += " - See complete parts list in Studio."
    elif not rows:
        status += "     No parts listed."
    text(status, x + 2 * scale, top - 0.66 * pitch, 2.65 * scale, bold=True)


def _pick_sheet_scale(
    front: ProjectedView,
    top: ProjectedView,
    side: ProjectedView,
    draw_w_mm: float,
    draw_h_mm: float,
    iso: ProjectedView | None,
    projection: str,
) -> float:
    total_model_w = front.width + side.width + max(60.0, 0.25 * max(front.width, side.width, 10.0))
    total_model_h = front.height + top.height + max(60.0, 0.25 * max(front.height, top.height, 10.0))
    needed_scale = max(total_model_w / max(draw_w_mm * 0.72, 1.0), total_model_h / max(draw_h_mm * 0.72, 1.0))
    if iso is not None:
        # Reserve the space the isometric actually occupies in the page layout.
        # Sheet views must all use the scale printed in the title block.
        gap = PAGE_VIEW_GAP_MM
        available_w = draw_w_mm - 18.0
        available_h = draw_h_mm - 20.0
        if projection == "first_angle":
            needed_scale = max(
                needed_scale,
                (side.width + front.width + iso.width) / (available_w - 2 * gap),
                iso.height / available_h,
            )
        else:
            needed_scale = max(
                needed_scale,
                (front.width + max(side.width, iso.width)) / (available_w - gap),
                (front.height + max(top.height, iso.height)) / (available_h - gap),
            )
    for s in STANDARD_SCALES:
        if s >= needed_scale:
            return s
    return math.ceil(needed_scale / 10.0) * 10.0


def _compute_3d_bbox(shape: TopoDS_Shape) -> tuple[float, float, float]:
    box = Bnd_Box()
    BRepBndLib.AddOptimal_s(shape, box)
    if box.IsVoid():
        return (0.0, 0.0, 0.0)
    xmin, ymin, zmin, xmax, ymax, zmax = box.Get()
    return (float(xmax - xmin), float(ymax - ymin), float(zmax - zmin))


def _sheet_contract(
    fmt: str, options: dict[str, Any]
) -> tuple[str | None, str, str, str, str]:
    # Canonical API fields win; retain the aliases for existing direct worker callers.
    paper = options.get("sheetSize", options.get("paperSize", "A3"))
    mode = options.get("purpose", options.get("sheetMode", "fabrication" if fmt == "dxf" else "permit"))
    projection = options.get("projection", "third_angle")
    if paper not in PAPER_SIZES_MM or mode not in ("permit", "fabrication") or projection not in ("third_angle", "first_angle"):
        raise ValueError("Invalid sheet size, purpose, or projection")
    title = str(options.get("title") or ("SpaceCrafter Orthographic Sheet" if fmt == "dxf" else "Signage Assembly"))
    revision = str(options.get("revision") or "A")
    return (None if fmt == "dxf" else paper), mode, projection, title, revision


def _mode_label(mode: str) -> str:
    return "PERMIT DRAFT" if mode == "permit" else "FABRICATION HANDOFF"


def _drawing_notes(mode: str, area_m2: float, options: dict[str, Any]) -> list[str]:
    if mode == "permit":
        elevation = options.get("elevationAboveGradeMm")
        elev_note = "" if elevation is None else f" Elevation: {float(elevation):.0f} mm."
        return [
            f"Sign area: {area_m2:.3f} m².{elev_note}",
            "Verify jurisdiction, elevation, attachment and specifications.",
        ]
    return [
        "Drawing for shop review.",
        "Verify material, tolerances and fabrication details before production.",
    ]


def _add_view_polylines(
    msp: Modelspace,
    view: ProjectedView,
    origin: tuple[float, float],
    *,
    scale: float = 1.0,
    include_hidden: bool,
    hidden_first: bool = False,
) -> None:
    ox, oy = origin
    outlines = ("OUTLINE", view.visible_polylines)
    hidden = ("HIDDEN", view.hidden_polylines if include_hidden else [])
    for layer, polylines in (hidden, outlines) if hidden_first else (outlines, hidden):
        for poly in polylines:
            if len(poly) >= 2:
                msp.add_lwpolyline([(ox + x * scale, oy + y * scale) for x, y in poly], dxfattribs={"layer": layer})


def export_sheet_dxf(
    shape: TopoDS_Shape,
    parts: list[PartRecord],
    options: dict[str, Any],
    output_path: Path,
    applied_materials: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Export true 1:1 mm orthographic DXF with real layers, DIMENSION entities, and title block."""
    include_hidden = bool(options.get("includeHiddenLines", True))
    include_iso = bool(options.get("includeIsometric", True))
    paper_key, sheet_mode, projection, title, rev = _sheet_contract("dxf", options)

    views = _compute_views(shape, include_iso=include_iso)
    front, top, side = views["front"], views["top"], views["side"]
    dx, dy, dz = _compute_3d_bbox(shape)

    doc = ezdxf.new("R2010", setup=True)
    doc.units = dxf_units.MM
    doc.header["$INSUNITS"] = 4  # Millimeters
    doc.header["$MEASUREMENT"] = 1  # Metric

    msp = doc.modelspace()
    # Define SpaceCrafter layers
    doc.layers.add("OUTLINE", color=7, linetype="CONTINUOUS")
    doc.layers.add("HIDDEN", color=8, linetype="DASHED")
    doc.layers.add("CENTERLINE", color=1, linetype="DASHDOT")
    doc.layers.add("DIMENSIONS", color=3, linetype="CONTINUOUS")
    doc.layers.add("TITLE_BLOCK", color=5, linetype="CONTINUOUS")
    doc.layers.add("ANNOTATIONS", color=2, linetype="CONTINUOUS")

    gap = max(40.0, 0.28 * max(front.width, front.height, 20.0))

    # True 1:1 mm coordinates in modelspace!
    if projection == "first_angle":
        front_pos = (side.width + gap, top.height + gap)
        top_pos = (side.width + gap, 0.0)
        side_pos = (0.0, top.height + gap)
        iso_pos = (front_pos[0] + front.width + gap, 0.0)
    else:
        # 3rd-angle: Front bottom-left, Top above Front, Right Side right of Front
        front_pos = (0.0, 0.0)
        top_pos = (0.0, front.height + gap)
        side_pos = (front.width + gap, 0.0)
        iso_pos = (front.width + gap, front.height + gap)

    placements = [
        ("FRONT ELEVATION", front, front_pos),
        ("TOP PLAN", top, top_pos),
        ("RIGHT SIDE", side, side_pos),
    ]
    if "iso" in views:
        placements.append(("ISOMETRIC", views["iso"], iso_pos))

    def draw_view(label: str, view: ProjectedView, origin: tuple[float, float]) -> None:
        ox, oy = origin
        _add_view_polylines(msp, view, origin, include_hidden=include_hidden)
        # Centerlines across view center
        cx = ox + view.width / 2.0
        cy = oy + view.height / 2.0
        ext = max(6.0, min(view.width, view.height) * 0.08)
        msp.add_line((ox - ext, cy), (ox + view.width + ext, cy), dxfattribs={"layer": "CENTERLINE"})
        msp.add_line((cx, oy - ext), (cx, oy + view.height + ext), dxfattribs={"layer": "CENTERLINE"})
        # View label
        txt_h = max(3.5, min(10.0, front.width * 0.03))
        msp.add_text(
            label,
            height=txt_h,
            dxfattribs={"layer": "ANNOTATIONS", "insert": (ox, oy - txt_h * 2.2)},
        )

    for lbl, v, pos in placements:
        draw_view(lbl, v, pos)

    # Real DXF DIMENSION entities (1:1 mm)
    dim_offset = max(16.0, gap * 0.35)
    dim_txt_h = max(3.0, min(8.0, front.width * 0.025))
    dim_override = {"dimtxt": dim_txt_h, "dimasz": dim_txt_h * 0.85, "dimexo": 2.0, "dimexe": 3.0}

    # Front width (X) & height (Z)
    fx, fy = front_pos
    d_w = msp.add_linear_dim(
        base=(fx + front.width / 2.0, fy - dim_offset),
        p1=(fx, fy),
        p2=(fx + front.width, fy),
        angle=0,
        override=dim_override,
        dxfattribs={"layer": "DIMENSIONS"},
    )
    d_w.render()

    d_h = msp.add_linear_dim(
        base=(fx - dim_offset, fy + front.height / 2.0),
        p1=(fx, fy),
        p2=(fx, fy + front.height),
        angle=90,
        override=dim_override,
        dxfattribs={"layer": "DIMENSIONS"},
    )
    d_h.render()

    # Side depth (Y)
    sx, sy = side_pos
    d_d = msp.add_linear_dim(
        base=(sx + side.width / 2.0, sy - dim_offset),
        p1=(sx, sy),
        p2=(sx + side.width, sy),
        angle=0,
        override=dim_override,
        dxfattribs={"layer": "DIMENSIONS"},
    )
    d_d.render()

    # Sheet border & title block around the 1:1 views in TITLE_BLOCK layer
    total_w = max(front_pos[0] + front.width, side_pos[0] + side.width, iso_pos[0] + (views["iso"].width if "iso" in views else 0.0))
    total_h = max(top_pos[1] + top.height, front_pos[1] + front.height, side_pos[1] + side.height, iso_pos[1] + (views["iso"].height if "iso" in views else 0.0))
    margin = max(40.0, gap)
    rows = _part_schedule(options, parts, applied_materials)
    width = max(SCHEDULE_BASE_WIDTH_MM, total_w + 2 * margin)
    schedule_h = SCHEDULE_ROW_MM * (len(rows) + 2) * width / SCHEDULE_BASE_WIDTH_MM
    tb_h = width * 0.09
    bx0, by0 = -margin, -margin - schedule_h - tb_h
    bx1, by1 = bx0 + width, total_h + margin
    msp.add_lwpolyline(
        [(bx0, by0), (bx1, by0), (bx1, by1), (bx0, by1), (bx0, by0)],
        dxfattribs={"layer": "TITLE_BLOCK"},
    )
    msp.add_line((bx0, by0 + tb_h), (bx1, by0 + tb_h), dxfattribs={"layer": "TITLE_BLOCK"})
    _add_schedule(msp, rows, options.get("modelRevision"), bx0, by0 + tb_h, width, model_space=True)

    project_name = str(options.get("projectName") or "SpaceCrafter Project")
    dwg_no = str(options.get("drawingNumber") or "SPC-001")
    mode_lbl = _mode_label(sheet_mode)
    proj_lbl = "3RD ANGLE PROJECTION" if projection == "third_angle" else "1ST ANGLE PROJECTION"
    title_lines = (
        f"SPACECRAFTER STUDIO  |  {mode_lbl}",
        f"TITLE: {title}   |   PROJECT: {project_name}",
        f"DWG: {dwg_no}  REV: {rev}  UNITS: MM (1:1)  ENV: {dx:.1f}x{dy:.1f}x{dz:.1f} mm",
        f"{proj_lbl} | 1:1 MODEL-SPACE PROJECTION, NOT CNC CUT PATHS",
    )
    for i, value in enumerate(title_lines):
        y = by0 + tb_h * (0.80 - i * 0.22)
        height = tb_h * (0.12 if i == 0 else 0.095)
        entity = msp.add_text(value, height=height, dxfattribs={"layer": "TITLE_BLOCK"})
        span = min(width - 12, stringWidth(value, "Helvetica", height / 0.73))
        entity.set_placement((bx0 + 6, y), (bx0 + 6 + span, y), align=TextEntityAlignment.FIT)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    doc.saveas(str(output_path))
    return {
        **_schedule_metadata(options),
        "contractVersion": 1,
        "format": "dxf",
        "scaleRatio": "1:1",
        "units": "mm",
        "paperSize": paper_key,
        "sheetMode": sheet_mode,
        "projection": projection,
        "title": title,
        "revision": rev,
        "artifactKind": "model_space_projection",
        "bboxMm": [round(dx, 3), round(dy, 3), round(dz, 3)],
        "views": {
            k: {"widthMm": round(v.width, 3), "heightMm": round(v.height, 3)}
            for k, v in views.items()
        },
    }


def _build_plot_document(
    shape: TopoDS_Shape,
    parts: list[PartRecord],
    options: dict[str, Any],
    fmt: str,
    applied_materials: dict[str, dict[str, Any]] | None = None,
) -> tuple[Drawing, layout.Page, dict[str, Any]]:
    """Create the shared, annotated DXF plot in paper mm, separate from the 1:1 shop layout."""
    paper_key, sheet_mode, projection, title, rev = _sheet_contract(fmt, options)
    assert paper_key is not None
    page_w, page_h = PAPER_SIZES_MM[paper_key]

    views = _compute_views(shape, include_iso=bool(options.get("includeIsometric", True)))
    front, top, side = views["front"], views["top"], views["side"]
    dx, dy, dz = _compute_3d_bbox(shape)

    margin = 10.0
    title_block_h = 46.0
    rows = _part_schedule(options, parts, applied_materials)
    schedule_h = SCHEDULE_ROW_MM * (min(len(rows), PLOT_PART_LIMIT) + 2)
    draw_x0 = margin + 4.0
    draw_y0 = margin + 4.0 + title_block_h + schedule_h + 6.0
    draw_w = page_w - 2 * margin - 8.0
    draw_h = page_h - 2 * margin - title_block_h - schedule_h - 10.0

    scale = _pick_sheet_scale(front, top, side, draw_w, draw_h, views.get("iso"), projection)
    inv_s = 1.0 / scale

    fw, fh = front.width * inv_s, front.height * inv_s
    th = top.height * inv_s
    sw = side.width * inv_s
    view_gap = PAGE_VIEW_GAP_MM

    if projection == "first_angle":
        # 1st-angle: Front top-left/mid, Top below Front, Side left of Front
        side_ox = draw_x0 + 18.0
        front_ox = side_ox + sw + view_gap
        top_ox = front_ox
        top_oy = draw_y0 + 16.0
        front_oy = top_oy + th + view_gap
        side_oy = front_oy
        iso_ox = front_ox + fw + view_gap
        iso_oy = top_oy
    else:
        # 3rd-angle: Front bottom-left, Top above Front, Right Side right of Front
        front_ox = draw_x0 + 18.0
        front_oy = draw_y0 + 16.0
        top_ox = front_ox
        top_oy = front_oy + fh + view_gap
        side_ox = front_ox + fw + view_gap
        side_oy = front_oy
        iso_ox = side_ox
        iso_oy = top_oy

    doc = ezdxf.new("R2010", units=dxf_units.MM)
    msp = doc.modelspace()
    doc.linetypes.new("PLOT_DASH", dxfattribs={"pattern": [2.7, 1.6, -1.1]})
    doc.linetypes.new("PLOT_CENTER", dxfattribs={"pattern": [6.0, 3.0, -1.2, 0.6, -1.2]})
    for name, color, weight, linetype in (
        ("OUTLINE", "#0f172a", 35, "CONTINUOUS"),
        ("HIDDEN", "#9ca3af", 20, "PLOT_DASH"),
        ("CENTERLINE", "#ef4444", 15, "PLOT_CENTER"),
        ("DIMENSIONS", "#2563eb", 18, "CONTINUOUS"),
        ("TITLE_BLOCK", "#111827", 40, "CONTINUOUS"),
    ):
        doc.layers.add(name, lineweight=weight, linetype=linetype).rgb = RGB.from_hex(color)
    doc.styles.new("PlotBold", dxfattribs={"font": "Helvetica-Bold"})
    doc.styles.new("PlotMono", dxfattribs={"font": "Courier"})

    def line(start, end, layer: str) -> None:
        msp.add_line(start, end, dxfattribs={"layer": layer})

    def label(
        text: str, x: float, y: float, height: float, color: str = "#334155",
        *, bold: bool = False, centered: bool = False, rotation: float = 0.0,
    ) -> None:
        entity = msp.add_text(text, height=height, dxfattribs={
            "style": "PlotBold" if bold else "Standard", "rotation": rotation,
        })
        entity.rgb = RGB.from_hex(color)
        entity.set_placement((x, y), align=TextEntityAlignment.CENTER if centered else TextEntityAlignment.LEFT)

    def rectangle(x: float, y: float, w: float, h: float, color: str, weight: int) -> None:
        msp.add_lwpolyline(
            [(x, y), (x + w, y), (x + w, y + h), (x, y + h)],
            close=True, dxfattribs={"layer": "TITLE_BLOCK", "lineweight": weight},
        ).rgb = RGB.from_hex(color)

    rectangle(margin, margin, page_w - 2 * margin, page_h - 2 * margin, "#111827", 60)
    inset = margin + 2
    rectangle(inset, inset, page_w - 2 * inset, page_h - 2 * inset, "#374151", 25)

    placements = [
        ("FRONT ELEVATION", front, front_ox, front_oy),
        ("TOP PLAN", top, top_ox, top_oy),
        ("RIGHT SIDE", side, side_ox, side_oy),
    ]
    if "iso" in views:
        placements.append(("ISOMETRIC", views["iso"], iso_ox, iso_oy))
    for name, view, ox, oy in placements:
        _add_view_polylines(
            msp, view, (ox, oy), scale=inv_s,
            include_hidden=bool(options.get("includeHiddenLines", True)), hidden_first=True,
        )
        vw, vh = view.width * inv_s, view.height * inv_s
        line((ox - 3, oy + vh / 2), (ox + vw + 3, oy + vh / 2), "CENTERLINE")
        line((ox + vw / 2, oy - 3), (ox + vw / 2, oy + vh + 3), "CENTERLINE")
        label(name, ox, oy - 5.0, 3.2, "#1e293b", bold=True)

    # Plot dimension linework is in paper mm; labels report the unscaled model measurements.
    for ox, oy, plotted_width, model_width in ((front_ox, front_oy, fw, dx), (side_ox, side_oy, sw, dy)):
        yd = oy - 9.5
        for x in (ox, ox + plotted_width):
            line((x, oy - 1), (x, yd - 2), "DIMENSIONS")
        line((ox, yd), (ox + plotted_width, yd), "DIMENSIONS")
        label(f"{model_width:.1f} mm", ox + plotted_width / 2, yd + 1.2, 3.0, "#1d4ed8", bold=True, centered=True)
    xd = front_ox - 8.5
    for y in (front_oy, front_oy + fh):
        line((front_ox - 1, y), (xd - 2, y), "DIMENSIONS")
    line((xd, front_oy), (xd, front_oy + fh), "DIMENSIONS")
    label(f"{dz:.1f} mm", xd - 1.5, front_oy + fh / 2, 3.0, "#1d4ed8", bold=True, centered=True, rotation=90)

    tb_w = page_w - 2 * inset
    tb_top = inset + title_block_h
    right = page_w - inset
    msp.add_solid([(inset, inset), (right, inset), (inset, tb_top), (right, tb_top)]).rgb = RGB.from_hex("#f8fafc")
    rectangle(inset, inset, tb_w, title_block_h, "#111827", 40)
    _add_schedule(msp, rows, options.get("modelRevision"), inset, tb_top, tb_w)
    col2_x = inset + tb_w * 0.42
    col3_x = col2_x + tb_w * 0.30
    for x in (col2_x, col3_x):
        msp.add_line((x, inset), (x, tb_top), dxfattribs={"lineweight": 35}).rgb = RGB.from_hex("#334155")

    area_m2 = (dx * dz) / 1_000_000.0
    notes = _drawing_notes(sheet_mode, area_m2, options)
    if options.get("notes"):
        notes.extend(textwrap.wrap(str(options["notes"]), width=62, max_lines=5, placeholder="..."))
    label("DRAWING NOTES", inset + 3, tb_top - 5, 2.9, "#0f172a", bold=True)
    for idx, value in enumerate(notes):
        label(value, inset + 3, tb_top - 11 - idx * 5, 2.4, "#475569")

    c2x = col2_x + 4
    third_angle = projection == "third_angle"
    label("3RD ANGLE PROJECTION" if third_angle else "1ST ANGLE PROJECTION", c2x, tb_top - 5, 2.8, "#0f172a", bold=True)
    sym_y = tb_top - 14
    cx, tx = (c2x + 8, c2x + 20) if third_angle else (c2x + 22, c2x + 8)
    for radius in (4.2, 2.1):
        msp.add_circle((cx, sym_y), radius, dxfattribs={"lineweight": 25}).rgb = RGB.from_hex("#0f172a")
    msp.add_lwpolyline(
        [(tx - 4, sym_y + 2.1), (tx + 4, sym_y + 4.2), (tx + 4, sym_y - 4.2), (tx - 4, sym_y - 2.1)],
        close=True, dxfattribs={"lineweight": 25},
    ).rgb = RGB.from_hex("#0f172a")
    label(f"OVERALL: {dx:.1f} × {dy:.1f} × {dz:.1f} mm", c2x, tb_top - 25, 2.6)
    label(f"FACE AREA: {area_m2:.3f} m² ({area_m2 * 10.7639:.2f} ft²)", c2x, tb_top - 30, 2.6)
    label(f"UNITS: MILLIMETERS  |  SHEET: {paper_key}", c2x, tb_top - 35, 2.6)

    c3x = col3_x + 4
    project_name = str(options.get("projectName") or "SpaceCrafter Project")
    dwg_no = str(options.get("drawingNumber") or "SPC-001")
    author = str(options.get("author") or "SpaceCrafter Studio")
    label("SPACECRAFTER STUDIO", c3x, tb_top - 6, 3.6, "#0f172a", bold=True)
    label(_mode_label(sheet_mode), c3x, tb_top - 11.5, 2.8, "#2563eb", bold=True)
    label(title[:34], c3x, tb_top - 18, 3.1, "#111827", bold=True)
    label(f"PROJECT: {project_name[:32]}", c3x, tb_top - 23.5, 2.6)
    label(f"DWG NO: {dwg_no}   REV: {rev}", c3x, tb_top - 29.5, 2.6)
    label(f"SCALE: 1:{scale:g}   DATE: {datetime.date.today().isoformat()}", c3x, tb_top - 35, 2.6)
    label(f"DRAWN BY: {author[:26]}", c3x, tb_top - 40.5, 2.5, "#475569")

    meta = {
        **_schedule_metadata(options),
        "contractVersion": 1,
        "format": fmt,
        "scaleRatio": f"1:{scale:g}",
        "units": "mm",
        "paperSize": paper_key,
        "sheetMode": sheet_mode,
        "projection": projection,
        "title": title,
        "revision": rev,
        "artifactKind": "scaled_drawing",
        "bboxMm": [round(dx, 3), round(dy, 3), round(dz, 3)],
        "views": {
            k: {"widthMm": round(v.width, 3), "heightMm": round(v.height, 3)}
            for k, v in views.items()
        },
    }
    return doc, layout.Page(page_w, page_h, layout.Units.mm), meta


class _SheetSVGRenderer(svg.SVGRenderBackend):
    """Keep projected outlines as measurable, top-level polylines in paper mm."""

    def __init__(self, page: layout.Page, settings: layout.Settings) -> None:
        super().__init__(page, settings)
        self.outlines: dict[str, ET.Element] = {}
        self.svg_units_per_mm = settings.page_output_scale_factor(page)
        self.root.set("viewBox", f"0 0 {page.width_in_mm:g} {page.height_in_mm:g}")
        self.background.set("width", "100%")
        self.background.set("height", "100%")
        self.entities.set("transform", f"scale({1 / self.svg_units_per_mm:.12g})")

    def draw_path(self, path: BkPath2d, properties: BackendProperties) -> None:
        if properties.layer != "OUTLINE" or path.has_curves or path.has_sub_paths:
            super().draw_path(path, properties)
            return
        scale = self.svg_units_per_mm
        points = " ".join(f"{p.x / scale:.3f},{p.y / scale:.3f}" for p in path.control_vertices())
        self.outlines[properties.handle] = ET.Element("polyline", {
            "points": points, "fill": "none", "stroke": properties.color[:7],
            "stroke-width": f"{self.resolve_stroke_width(properties.lineweight) / scale:g}",
            "stroke-linecap": "round", "stroke-linejoin": "round",
        })


class _SheetSVGBackend(svg.SVGBackend):
    def make_backend(self, page: layout.Page, settings: layout.Settings) -> _SheetSVGRenderer:
        renderer = _SheetSVGRenderer(page, settings)
        self.outlines = renderer.outlines
        return renderer


def _record_plot(doc: Drawing) -> _SheetSVGBackend:
    backend = _SheetSVGBackend()
    # Render annotations as native, searchable text from the same DXF TEXT
    # entities; ezdxf's default frontend would turn each glyph into outlines.
    Frontend(RenderContext(doc), backend, Configuration(background_policy=BackgroundPolicy.WHITE)).draw_layout(
        doc.modelspace(), filter_func=lambda entity: entity.dxftype() != "TEXT",
    )
    return backend


def _render_plot_svg(doc: Drawing, page: layout.Page, backend: _SheetSVGBackend) -> str:
    root = backend.get_xml_root_element(
        page,
        settings=layout.Settings(fit_page=False),
        render_box=BoundingBox2d([(0, 0), (page.width_in_mm, page.height_in_mm)]),
    )
    # Merge native text and the measurable outlines in modelspace entity order.
    for entity in doc.modelspace():
        if isinstance(entity, Text):
            align, point, _ = entity.get_placement()
            x, y = point.x, page.height_in_mm - point.y
            text = ET.SubElement(root, "text", {
                "x": f"{x:g}", "y": f"{y:g}", "fill": RGB(*entity.rgb).to_hex(),
                "font-family": "Helvetica, Arial, sans-serif", "font-size": f"{entity.dxf.height:g}",
            })
            if align == TextEntityAlignment.CENTER:
                text.set("text-anchor", "middle")
            if entity.dxf.rotation:
                text.set("transform", f"rotate({-entity.dxf.rotation:g} {x:g} {y:g})")
            if entity.dxf.style == "PlotBold":
                text.set("font-weight", "bold")
            elif entity.dxf.style == "PlotMono":
                text.set("font-family", "Courier, monospace")
                text.set("{http://www.w3.org/XML/1998/namespace}space", "preserve")
            text.text = entity.dxf.text
        elif entity.dxf.handle in backend.outlines:
            root.append(backend.outlines[entity.dxf.handle])
    return ET.tostring(root, encoding="unicode")


class _ReportLabBackend(Backend):
    """Replay the ezdxf vector recording on a ReportLab canvas in paper mm."""

    def __init__(self, canvas: rl_canvas.Canvas) -> None:
        super().__init__()
        self.canvas = canvas
        canvas.setLineCap(1)
        canvas.setLineJoin(1)

    def set_background(self, color: str) -> None:
        pass  # The paper is already white.

    def clear(self) -> None:
        raise NotImplementedError

    def finalize(self) -> None:
        pass  # Page finalization belongs to the exporter.

    def draw_image(self, image_data: ImageData, properties: BackendProperties) -> None:
        raise NotImplementedError("Sheet geometry must be vector")

    def _stroke(self, properties: BackendProperties) -> None:
        self.canvas.setStrokeColor(HexColor(properties.color[:7]))
        self.canvas.setLineWidth(max(0.05, properties.lineweight))

    def draw_point(self, pos: Vec2, properties: BackendProperties) -> None:
        self.canvas.setFillColor(HexColor(properties.color[:7]))
        self.canvas.circle(pos.x, pos.y, max(0.05, properties.lineweight) / 2, stroke=0, fill=1)

    def draw_line(self, start: Vec2, end: Vec2, properties: BackendProperties) -> None:
        self._stroke(properties)
        self.canvas.line(*start, *end)

    def draw_solid_lines(self, lines, properties: BackendProperties) -> None:
        self._stroke(properties)
        self.canvas.lines([(*start, *end) for start, end in lines])

    @staticmethod
    def _append_path(pdf_path, path: BkPath2d) -> None:
        current = path.start
        pdf_path.moveTo(*current)
        for cmd in path.commands():
            end = cmd.end
            if cmd.type == Command.MOVE_TO:
                pdf_path.moveTo(*end)
            elif cmd.type == Command.LINE_TO:
                pdf_path.lineTo(*end)
            elif cmd.type == Command.CURVE3_TO:
                # Convert a quadratic curve to its equivalent cubic.
                c1 = current + (cmd.ctrl - current) * (2 / 3)
                c2 = end + (cmd.ctrl - end) * (2 / 3)
                pdf_path.curveTo(*c1, *c2, *end)
            elif cmd.type == Command.CURVE4_TO:
                pdf_path.curveTo(*cmd.ctrl1, *cmd.ctrl2, *end)
            current = end

    def draw_path(self, path: BkPath2d, properties: BackendProperties) -> None:
        self._stroke(properties)
        pdf_path = self.canvas.beginPath()
        self._append_path(pdf_path, path)
        self.canvas.drawPath(pdf_path)

    def draw_filled_paths(self, paths, properties: BackendProperties) -> None:
        pdf_path = self.canvas.beginPath()
        for path in paths:
            self._append_path(pdf_path, path)
        self.canvas.setFillColor(HexColor(properties.color[:7]))
        self.canvas.drawPath(pdf_path, stroke=0, fill=1)

    def draw_filled_polygon(self, points: BkPoints2d, properties: BackendProperties) -> None:
        start, *rest = points.vertices()
        pdf_path = self.canvas.beginPath()
        pdf_path.moveTo(*start)
        for point in rest:
            pdf_path.lineTo(*point)
        pdf_path.close()
        self.canvas.setFillColor(HexColor(properties.color[:7]))
        self.canvas.drawPath(pdf_path, stroke=0, fill=1)


def export_sheet_svg(
    shape: TopoDS_Shape,
    parts: list[PartRecord],
    options: dict[str, Any],
    output_path: Path,
    applied_materials: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    doc, page, meta = _build_plot_document(shape, parts, options, "svg", applied_materials)
    svg_preview = _render_plot_svg(doc, page, _record_plot(doc))
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(svg_preview, encoding="utf-8")
    meta["svgPreview"] = svg_preview
    return meta


def export_sheet_pdf(
    shape: TopoDS_Shape,
    parts: list[PartRecord],
    options: dict[str, Any],
    output_path: Path,
    applied_materials: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Plot the same vector records in the PDF and its SVG preview."""
    doc, page, meta = _build_plot_document(shape, parts, options, "pdf", applied_materials)
    recording = _record_plot(doc)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    c = rl_canvas.Canvas(str(output_path), pagesize=(page.width_in_mm * RL_MM, page.height_in_mm * RL_MM))
    c.setTitle(meta["title"])
    c.scale(RL_MM, RL_MM)
    # Render before SVGBackend transforms the shared recording to SVG coordinates.
    recording.player().replay(_ReportLabBackend(c))
    for entity in doc.modelspace().query("TEXT"):
        align, point, _ = entity.get_placement()
        c.saveState()
        c.translate(point.x, point.y)
        c.rotate(entity.dxf.rotation)
        c.setFillColor(HexColor(RGB(*entity.rgb).to_hex()))
        font = {"PlotBold": "Helvetica-Bold", "PlotMono": "Courier"}.get(entity.dxf.style, "Helvetica")
        c.setFont(font, entity.dxf.height)
        draw_text = c.drawCentredString if align == TextEntityAlignment.CENTER else c.drawString
        draw_text(0, 0, entity.dxf.text)
        c.restoreState()

    meta["svgPreview"] = _render_plot_svg(doc, page, recording)
    c.showPage()
    c.save()
    return meta


def generate_orthographic_sheet(
    step_path: Path,
    options: dict[str, Any],
    output_path: Path,
    applied_materials: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    parts, _units = load_step_parts(step_path)
    shape = _compound_from_parts(parts)
    fmt = str(options.get("format") or "svg").lower()
    if fmt == "dxf":
        return export_sheet_dxf(shape, parts, options, output_path, applied_materials)
    if fmt == "pdf":
        return export_sheet_pdf(shape, parts, options, output_path, applied_materials)
    if fmt == "svg":
        return export_sheet_svg(shape, parts, options, output_path, applied_materials)
    raise ValueError(f"Unsupported sheet export format: {fmt}")
