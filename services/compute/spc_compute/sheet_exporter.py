"""Deterministic STEP -> 2D Orthographic Permit & Fabrication Sheet Exporter (DXF / PDF / SVG)."""

from __future__ import annotations

import datetime
import io
import math
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from xml.sax.saxutils import escape

import ezdxf
from ezdxf import units as dxf_units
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
from reportlab.graphics import renderPDF
from reportlab.lib.colors import HexColor
from reportlab.lib.units import mm as RL_MM
from reportlab.pdfgen import canvas as rl_canvas

from .cad_engine import PartRecord, _compound_from_parts, _extract_planar_faces_for_part, load_step_parts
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


def _material_schedule_lines(
    parts: list[PartRecord],
    applied_materials: dict[str, dict[str, Any]] | None,
) -> list[dict[str, str]]:
    rows: list[dict[str, str]] = []
    applied = applied_materials or {}
    for idx, p in enumerate(parts, start=1):
        entry = applied.get(f"part:{p.part_id}")
        mat_id = entry["materialId"] if entry else p.material_id
        mat = get_material(mat_id)
        box = Bnd_Box()
        BRepBndLib.AddOptimal_s(p.shape, box)
        xmin, ymin, zmin, xmax, ymax, zmax = box.Get()
        rows.append(
            {
                "item": str(idx),
                "part": p.name[:24],
                "material": mat.name[:32],
                "dims": f"{xmax - xmin:.1f} x {ymax - ymin:.1f} x {zmax - zmin:.1f} mm",
            }
        )
    return rows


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


def _drawing_notes(mode: str, area_m2: float, options: dict[str, Any]) -> str:
    if mode == "permit":
        elevation = options.get("elevationAboveGradeMm")
        elev_note = "" if elevation is None else f" Elevation: {float(elevation):.0f} mm."
        return f"Sign area: {area_m2:.3f} m².{elev_note} Verify jurisdiction, elevation, attachment and specifications."
    return "Drawing for shop review. Verify material, tolerances and fabrication details before production."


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
        for poly in view.visible_polylines:
            if len(poly) >= 2:
                msp.add_lwpolyline([(ox + x, oy + y) for x, y in poly], dxfattribs={"layer": "OUTLINE"})
        if include_hidden:
            for poly in view.hidden_polylines:
                if len(poly) >= 2:
                    msp.add_lwpolyline([(ox + x, oy + y) for x, y in poly], dxfattribs={"layer": "HIDDEN"})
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
    tb_h = max(55.0, total_h * 0.18)
    bx0, by0 = -margin, -margin - tb_h
    bx1, by1 = total_w + margin, total_h + margin
    msp.add_lwpolyline(
        [(bx0, by0), (bx1, by0), (bx1, by1), (bx0, by1), (bx0, by0)],
        dxfattribs={"layer": "TITLE_BLOCK"},
    )
    # Title block box bottom-right
    tb_w = min(bx1 - bx0, max(180.0, (bx1 - bx0) * 0.45))
    tx0 = bx1 - tb_w
    msp.add_lwpolyline(
        [(tx0, by0), (bx1, by0), (bx1, by0 + tb_h), (tx0, by0 + tb_h), (tx0, by0)],
        dxfattribs={"layer": "TITLE_BLOCK"},
    )
    project_name = str(options.get("projectName") or "SpaceCrafter Project")
    dwg_no = str(options.get("drawingNumber") or "SPC-001")
    mode_lbl = _mode_label(sheet_mode)
    proj_lbl = "3RD ANGLE PROJECTION" if projection == "third_angle" else "1ST ANGLE PROJECTION"
    th = max(3.5, tb_h * 0.14)
    msp.add_text(
        f"SPACECRAFTER STUDIO  |  {mode_lbl}",
        height=th,
        dxfattribs={"layer": "TITLE_BLOCK", "insert": (tx0 + 6.0, by0 + tb_h - th * 1.8)},
    )
    msp.add_text(
        f"TITLE: {title}   |   PROJECT: {project_name}",
        height=th * 0.85,
        dxfattribs={"layer": "TITLE_BLOCK", "insert": (tx0 + 6.0, by0 + tb_h - th * 3.5)},
    )
    msp.add_text(
        f"DWG: {dwg_no}  REV: {rev}  UNITS: MM (1:1)  ENV: {dx:.1f}x{dy:.1f}x{dz:.1f} mm",
        height=th * 0.8,
        dxfattribs={"layer": "TITLE_BLOCK", "insert": (tx0 + 6.0, by0 + tb_h - th * 5.0)},
    )
    msp.add_text(
        f"{proj_lbl} | 1:1 MODEL-SPACE PROJECTION, NOT CNC CUT PATHS",
        height=th * 0.65,
        dxfattribs={"layer": "TITLE_BLOCK", "insert": (tx0 + 6.0, by0 + tb_h - th * 6.25)},
    )

    output_path.parent.mkdir(parents=True, exist_ok=True)
    doc.saveas(str(output_path))
    return {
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


def _build_sheet_svg_and_meta(
    shape: TopoDS_Shape,
    parts: list[PartRecord],
    options: dict[str, Any],
    applied_materials: dict[str, dict[str, Any]] | None = None,
) -> tuple[str, dict[str, Any]]:
    paper_key, sheet_mode, projection, title, rev = _sheet_contract("svg", options)
    page_w, page_h = PAPER_SIZES_MM[paper_key]
    include_hidden = bool(options.get("includeHiddenLines", True))
    include_iso = bool(options.get("includeIsometric", True))

    views = _compute_views(shape, include_iso=include_iso)
    front, top, side = views["front"], views["top"], views["side"]
    dx, dy, dz = _compute_3d_bbox(shape)

    margin = 10.0
    title_block_h = 46.0
    draw_x0 = margin + 4.0
    draw_y0 = margin + 4.0
    draw_w = page_w - 2 * margin - 8.0
    draw_h = page_h - 2 * margin - title_block_h - 10.0

    scale = _pick_sheet_scale(front, top, side, draw_w, draw_h, views.get("iso"), projection)
    inv_s = 1.0 / scale

    fw, fh = front.width * inv_s, front.height * inv_s
    tw, th = top.width * inv_s, top.height * inv_s
    sw, sh = side.width * inv_s, side.height * inv_s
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

    # Note: SVG Y goes down; our internal sheet coordinates use Y-up from bottom of page,
    # converted via sy(y) = page_h - y!
    def sy(y: float) -> float:
        return page_h - y

    svg_parts: list[str] = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{page_w}mm" height="{page_h}mm" viewBox="0 0 {page_w} {page_h}">',
        '<rect x="0" y="0" width="100%" height="100%" fill="#ffffff" />',
        # Outer & inner border
        f'<rect x="{margin}" y="{margin}" width="{page_w - 2*margin}" height="{page_h - 2*margin}" fill="none" stroke="#111827" stroke-width="0.6" />',
        f'<rect x="{margin+2}" y="{margin+2}" width="{page_w - 2*margin - 4}" height="{page_h - 2*margin - 4}" fill="none" stroke="#374151" stroke-width="0.25" />',
    ]

    def emit_view(label: str, view: ProjectedView, ox: float, oy: float) -> None:
        if include_hidden:
            for poly in view.hidden_polylines:
                if len(poly) < 2:
                    continue
                pts_str = " ".join(f"{ox + x*inv_s:.2f},{sy(oy + y*inv_s):.2f}" for x, y in poly)
                svg_parts.append(
                    f'<polyline points="{pts_str}" fill="none" stroke="#9ca3af" stroke-width="0.2" stroke-dasharray="1.6,1.1" />'
                )
        for poly in view.visible_polylines:
            if len(poly) < 2:
                continue
            pts_str = " ".join(f"{ox + x*inv_s:.2f},{sy(oy + y*inv_s):.2f}" for x, y in poly)
            svg_parts.append(
                f'<polyline points="{pts_str}" fill="none" stroke="#0f172a" stroke-width="0.38" stroke-linejoin="round" />'
            )
        vw, vh = view.width * inv_s, view.height * inv_s
        # Centerlines
        svg_parts.append(
            f'<line x1="{ox - 3:.2f}" y1="{sy(oy + vh/2):.2f}" x2="{ox + vw + 3:.2f}" y2="{sy(oy + vh/2):.2f}" stroke="#ef4444" stroke-width="0.15" stroke-dasharray="3,1.2,0.6,1.2" />'
        )
        svg_parts.append(
            f'<line x1="{ox + vw/2:.2f}" y1="{sy(oy - 3):.2f}" x2="{ox + vw/2:.2f}" y2="{sy(oy + vh + 3):.2f}" stroke="#ef4444" stroke-width="0.15" stroke-dasharray="3,1.2,0.6,1.2" />'
        )
        # View title
        svg_parts.append(
            f'<text x="{ox:.2f}" y="{sy(oy - 5.0):.2f}" font-family="DejaVu Sans, Arial, sans-serif" font-size="3.2" font-weight="700" fill="#1e293b">{escape(label)}</text>'
        )

    def emit_h_dim(x1: float, x2: float, y_ref: float, offset_down: float, label_text: str) -> None:
        yd = y_ref - offset_down
        svg_parts.append(
            f'<line x1="{x1:.2f}" y1="{sy(y_ref - 1):.2f}" x2="{x1:.2f}" y2="{sy(yd - 2):.2f}" stroke="#2563eb" stroke-width="0.18" />'
        )
        svg_parts.append(
            f'<line x1="{x2:.2f}" y1="{sy(y_ref - 1):.2f}" x2="{x2:.2f}" y2="{sy(yd - 2):.2f}" stroke="#2563eb" stroke-width="0.18" />'
        )
        svg_parts.append(
            f'<line x1="{x1:.2f}" y1="{sy(yd):.2f}" x2="{x2:.2f}" y2="{sy(yd):.2f}" stroke="#2563eb" stroke-width="0.22" />'
        )
        mx = (x1 + x2) / 2.0
        svg_parts.append(
            f'<text x="{mx:.2f}" y="{sy(yd + 1.2):.2f}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="3.0" font-weight="600" fill="#1d4ed8">{escape(label_text)}</text>'
        )

    def emit_v_dim(y1: float, y2: float, x_ref: float, offset_left: float, label_text: str) -> None:
        xd = x_ref - offset_left
        svg_parts.append(
            f'<line x1="{x_ref - 1:.2f}" y1="{sy(y1):.2f}" x2="{xd - 2:.2f}" y2="{sy(y1):.2f}" stroke="#2563eb" stroke-width="0.18" />'
        )
        svg_parts.append(
            f'<line x1="{x_ref - 1:.2f}" y1="{sy(y2):.2f}" x2="{xd - 2:.2f}" y2="{sy(y2):.2f}" stroke="#2563eb" stroke-width="0.18" />'
        )
        svg_parts.append(
            f'<line x1="{xd:.2f}" y1="{sy(y1):.2f}" x2="{xd:.2f}" y2="{sy(y2):.2f}" stroke="#2563eb" stroke-width="0.22" />'
        )
        my = (y1 + y2) / 2.0
        svg_parts.append(
            f'<text x="{xd - 1.5:.2f}" y="{sy(my):.2f}" text-anchor="middle" transform="rotate(-90 {xd - 1.5:.2f} {sy(my):.2f})" font-family="DejaVu Sans, Arial, sans-serif" font-size="3.0" font-weight="600" fill="#1d4ed8">{escape(label_text)}</text>'
        )

    # Note: SVG layout uses Y-up coordinates converted via sy(y), with title block at bottom!
    # Shift view origins upward above title block
    y_shift = title_block_h + 6.0
    front_oy += y_shift
    top_oy += y_shift
    side_oy += y_shift
    iso_oy += y_shift

    emit_view("FRONT ELEVATION", front, front_ox, front_oy)
    emit_view("TOP PLAN", top, top_ox, top_oy)
    emit_view("RIGHT SIDE", side, side_ox, side_oy)
    if "iso" in views:
        iso = views["iso"]
        # Fit isometric neatly if needed
        emit_view("ISOMETRIC", iso, iso_ox, iso_oy)

    emit_h_dim(front_ox, front_ox + fw, front_oy, 9.5, f"{dx:.1f} mm")
    emit_v_dim(front_oy, front_oy + fh, front_ox, 8.5, f"{dz:.1f} mm")
    emit_h_dim(side_ox, side_ox + sw, side_oy, 9.5, f"{dy:.1f} mm")

    # Title block + Material/Finish Schedule at bottom
    tb_y_top = sy(margin + 2 + title_block_h)
    tb_x0 = margin + 2
    tb_w = page_w - 2 * margin - 4
    svg_parts.append(
        f'<rect x="{tb_x0:.2f}" y="{tb_y_top:.2f}" width="{tb_w:.2f}" height="{title_block_h:.2f}" fill="#f8fafc" stroke="#111827" stroke-width="0.45" />'
    )

    col1_w = tb_w * 0.42
    col2_w = tb_w * 0.30
    col3_x = tb_x0 + col1_w + col2_w
    svg_parts.append(
        f'<line x1="{tb_x0 + col1_w:.2f}" y1="{tb_y_top:.2f}" x2="{tb_x0 + col1_w:.2f}" y2="{tb_y_top + title_block_h:.2f}" stroke="#334155" stroke-width="0.3" />'
    )
    svg_parts.append(
        f'<line x1="{col3_x:.2f}" y1="{tb_y_top:.2f}" x2="{col3_x:.2f}" y2="{tb_y_top + title_block_h:.2f}" stroke="#334155" stroke-width="0.3" />'
    )

    # Column 1: Material Schedule & Permit/Fabrication Notes
    sched_rows = _material_schedule_lines(parts, applied_materials)[:4]
    svg_parts.append(
        f'<text x="{tb_x0 + 3:.2f}" y="{tb_y_top + 5:.2f}" font-family="DejaVu Sans, Arial, sans-serif" font-size="2.9" font-weight="700" fill="#0f172a">MATERIAL &amp; FINISH SCHEDULE</text>'
    )
    for idx, row in enumerate(sched_rows):
        ry = tb_y_top + 9.5 + idx * 4.6
        svg_parts.append(
            f'<text x="{tb_x0 + 3:.2f}" y="{ry:.2f}" font-family="DejaVu Sans, Arial, sans-serif" font-size="2.5" fill="#334155">#{row["item"]} {escape(row["part"])}: {escape(row["material"])} ({escape(row["dims"])})</text>'
        )

    area_m2 = (dx * dz) / 1_000_000.0
    area_sqft = area_m2 * 10.7639
    note_line = _drawing_notes(sheet_mode, area_m2, options)
    if options.get("notes"):
        note_line = f"{note_line} {options['notes']}"
    svg_parts.append(
        f'<text x="{tb_x0 + 3:.2f}" y="{tb_y_top + title_block_h - 4.5:.2f}" font-family="DejaVu Sans, Arial, sans-serif" font-size="2.4" fill="#475569">{escape(note_line[:118])}</text>'
    )

    # Column 2: Projection Symbol & Dimensions Summary
    c2x = tb_x0 + col1_w + 4.0
    proj_lbl = "3RD ANGLE PROJECTION" if projection == "third_angle" else "1ST ANGLE PROJECTION"
    svg_parts.append(
        f'<text x="{c2x:.2f}" y="{tb_y_top + 5:.2f}" font-family="DejaVu Sans, Arial, sans-serif" font-size="2.8" font-weight="700" fill="#0f172a">{proj_lbl}</text>'
    )
    # Draw ISO projection symbol (cone frustum + concentric circles)
    sym_y = tb_y_top + 14.0
    if projection == "third_angle":
        cx_c, tx_c = c2x + 8.0, c2x + 20.0
    else:
        tx_c, cx_c = c2x + 8.0, c2x + 22.0
    svg_parts.append(f'<circle cx="{cx_c:.2f}" cy="{sym_y:.2f}" r="4.2" fill="none" stroke="#0f172a" stroke-width="0.3" />')
    svg_parts.append(f'<circle cx="{cx_c:.2f}" cy="{sym_y:.2f}" r="2.1" fill="none" stroke="#0f172a" stroke-width="0.3" />')
    svg_parts.append(
        f'<polygon points="{tx_c - 4:.2f},{sym_y - 2.1:.2f} {tx_c + 4:.2f},{sym_y - 4.2:.2f} {tx_c + 4:.2f},{sym_y + 4.2:.2f} {tx_c - 4:.2f},{sym_y + 2.1:.2f}" fill="none" stroke="#0f172a" stroke-width="0.3" />'
    )
    svg_parts.append(
        f'<text x="{c2x:.2f}" y="{tb_y_top + 25.0:.2f}" font-family="DejaVu Sans, Arial, sans-serif" font-size="2.6" fill="#334155">OVERALL: {dx:.1f} × {dy:.1f} × {dz:.1f} mm</text>'
    )
    svg_parts.append(
        f'<text x="{c2x:.2f}" y="{tb_y_top + 30.0:.2f}" font-family="DejaVu Sans, Arial, sans-serif" font-size="2.6" fill="#334155">FACE AREA: {area_m2:.3f} m² ({area_sqft:.2f} ft²)</text>'
    )
    svg_parts.append(
        f'<text x="{c2x:.2f}" y="{tb_y_top + 35.0:.2f}" font-family="DejaVu Sans, Arial, sans-serif" font-size="2.6" fill="#334155">UNITS: MILLIMETERS  |  SHEET: {escape(paper_key)}</text>'
    )

    # Column 3: SpaceCrafter Title Block
    project_name = str(options.get("projectName") or "SpaceCrafter Project")
    dwg_no = str(options.get("drawingNumber") or "SPC-001")
    author = str(options.get("author") or "SpaceCrafter Studio")
    today_str = datetime.date.today().isoformat()
    mode_badge = _mode_label(sheet_mode)

    svg_parts.append(
        f'<text x="{col3_x + 4:.2f}" y="{tb_y_top + 6:.2f}" font-family="DejaVu Sans, Arial, sans-serif" font-size="3.6" font-weight="700" fill="#0f172a">SPACECRAFTER STUDIO</text>'
    )
    svg_parts.append(
        f'<text x="{col3_x + 4:.2f}" y="{tb_y_top + 11.5:.2f}" font-family="DejaVu Sans, Arial, sans-serif" font-size="2.8" font-weight="700" fill="#2563eb">{mode_badge}</text>'
    )
    svg_parts.append(
        f'<text x="{col3_x + 4:.2f}" y="{tb_y_top + 18.0:.2f}" font-family="DejaVu Sans, Arial, sans-serif" font-size="3.1" font-weight="700" fill="#111827">{escape(title[:34])}</text>'
    )
    svg_parts.append(
        f'<text x="{col3_x + 4:.2f}" y="{tb_y_top + 23.5:.2f}" font-family="DejaVu Sans, Arial, sans-serif" font-size="2.6" fill="#334155">PROJECT: {escape(project_name[:32])}</text>'
    )
    svg_parts.append(
        f'<text x="{col3_x + 4:.2f}" y="{tb_y_top + 29.5:.2f}" font-family="DejaVu Sans, Arial, sans-serif" font-size="2.6" fill="#334155">DWG NO: {escape(dwg_no)}   REV: {escape(rev)}</text>'
    )
    svg_parts.append(
        f'<text x="{col3_x + 4:.2f}" y="{tb_y_top + 35.0:.2f}" font-family="DejaVu Sans, Arial, sans-serif" font-size="2.6" fill="#334155">SCALE: 1:{scale:g}   DATE: {today_str}</text>'
    )
    svg_parts.append(
        f'<text x="{col3_x + 4:.2f}" y="{tb_y_top + 40.5:.2f}" font-family="DejaVu Sans, Arial, sans-serif" font-size="2.5" fill="#475569">DRAWN BY: {escape(author[:26])}</text>'
    )

    svg_parts.append("</svg>")
    svg_str = "\n".join(svg_parts)

    meta = {
        "contractVersion": 1,
        "format": "svg",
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
        "svgPreview": svg_str,
    }
    return svg_str, meta


def export_sheet_svg(
    shape: TopoDS_Shape,
    parts: list[PartRecord],
    options: dict[str, Any],
    output_path: Path,
    applied_materials: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    svg_str, meta = _build_sheet_svg_and_meta(shape, parts, options, applied_materials)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(svg_str, encoding="utf-8")
    return meta


def export_sheet_pdf(
    shape: TopoDS_Shape,
    parts: list[PartRecord],
    options: dict[str, Any],
    output_path: Path,
    applied_materials: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Export true vector PDF engineering sheet using ReportLab."""
    paper_key, sheet_mode, projection, title, rev = _sheet_contract("pdf", options)
    page_w, page_h = PAPER_SIZES_MM[paper_key]
    include_hidden = bool(options.get("includeHiddenLines", True))
    include_iso = bool(options.get("includeIsometric", True))

    views = _compute_views(shape, include_iso=include_iso)
    front, top, side = views["front"], views["top"], views["side"]
    dx, dy, dz = _compute_3d_bbox(shape)

    margin = 10.0
    title_block_h = 46.0
    draw_x0 = margin + 4.0
    draw_y0 = margin + 4.0 + title_block_h + 6.0
    draw_w = page_w - 2 * margin - 8.0
    draw_h = page_h - 2 * margin - title_block_h - 10.0

    scale = _pick_sheet_scale(front, top, side, draw_w, draw_h, views.get("iso"), projection)
    inv_s = 1.0 / scale

    fw, fh = front.width * inv_s, front.height * inv_s
    tw, th = top.width * inv_s, top.height * inv_s
    sw, _sh = side.width * inv_s, side.height * inv_s
    view_gap = PAGE_VIEW_GAP_MM

    if projection == "first_angle":
        side_ox = draw_x0 + 18.0
        front_ox = side_ox + sw + view_gap
        top_ox = front_ox
        top_oy = draw_y0 + 16.0
        front_oy = top_oy + th + view_gap
        side_oy = front_oy
        iso_ox = front_ox + fw + view_gap
        iso_oy = top_oy
    else:
        front_ox = draw_x0 + 18.0
        front_oy = draw_y0 + 16.0
        top_ox = front_ox
        top_oy = front_oy + fh + view_gap
        side_ox = front_ox + fw + view_gap
        side_oy = front_oy
        iso_ox = side_ox
        iso_oy = top_oy

    output_path.parent.mkdir(parents=True, exist_ok=True)
    c = rl_canvas.Canvas(str(output_path), pagesize=(page_w * RL_MM, page_h * RL_MM))
    c.setTitle(title)

    # Borders
    c.setStrokeColor(HexColor("#111827"))
    c.setLineWidth(1.2)
    c.rect(margin * RL_MM, margin * RL_MM, (page_w - 2 * margin) * RL_MM, (page_h - 2 * margin) * RL_MM)
    c.setStrokeColor(HexColor("#374151"))
    c.setLineWidth(0.5)
    c.rect((margin + 2) * RL_MM, (margin + 2) * RL_MM, (page_w - 2 * margin - 4) * RL_MM, (page_h - 2 * margin - 4) * RL_MM)

    def draw_pdf_view(label: str, view: ProjectedView, ox: float, oy: float) -> None:
        if include_hidden:
            c.setStrokeColor(HexColor("#9ca3af"))
            c.setLineWidth(0.45)
            c.setDash(3, 2)
            for poly in view.hidden_polylines:
                if len(poly) < 2:
                    continue
                p = c.beginPath()
                p.moveTo((ox + poly[0][0] * inv_s) * RL_MM, (oy + poly[0][1] * inv_s) * RL_MM)
                for px, py in poly[1:]:
                    p.lineTo((ox + px * inv_s) * RL_MM, (oy + py * inv_s) * RL_MM)
                c.drawPath(p)
            c.setDash()

        c.setStrokeColor(HexColor("#0f172a"))
        c.setLineWidth(0.95)
        for poly in view.visible_polylines:
            if len(poly) < 2:
                continue
            p = c.beginPath()
            p.moveTo((ox + poly[0][0] * inv_s) * RL_MM, (oy + poly[0][1] * inv_s) * RL_MM)
            for px, py in poly[1:]:
                p.lineTo((ox + px * inv_s) * RL_MM, (oy + py * inv_s) * RL_MM)
            c.drawPath(p)

        vw, vh = view.width * inv_s, view.height * inv_s
        c.setStrokeColor(HexColor("#ef4444"))
        c.setLineWidth(0.35)
        c.setDash([6, 2, 1.5, 2])
        c.line((ox - 3) * RL_MM, (oy + vh / 2) * RL_MM, (ox + vw + 3) * RL_MM, (oy + vh / 2) * RL_MM)
        c.line((ox + vw / 2) * RL_MM, (oy - 3) * RL_MM, (ox + vw / 2) * RL_MM, (oy + vh + 3) * RL_MM)
        c.setDash()

        c.setFillColor(HexColor("#1e293b"))
        c.setFont("Helvetica-Bold", 8)
        c.drawString(ox * RL_MM, (oy - 5.5) * RL_MM, label)

    draw_pdf_view("FRONT ELEVATION", front, front_ox, front_oy)
    draw_pdf_view("TOP PLAN", top, top_ox, top_oy)
    draw_pdf_view("RIGHT SIDE", side, side_ox, side_oy)
    if "iso" in views:
        draw_pdf_view("ISOMETRIC", views["iso"], iso_ox, iso_oy)

    # Dimensions
    c.setStrokeColor(HexColor("#2563eb"))
    c.setFillColor(HexColor("#1d4ed8"))
    c.setLineWidth(0.55)
    c.setFont("Helvetica-Bold", 7.5)

    # Width on Front
    yd = front_oy - 9.5
    c.line(front_ox * RL_MM, (front_oy - 1) * RL_MM, front_ox * RL_MM, (yd - 2) * RL_MM)
    c.line((front_ox + fw) * RL_MM, (front_oy - 1) * RL_MM, (front_ox + fw) * RL_MM, (yd - 2) * RL_MM)
    c.line(front_ox * RL_MM, yd * RL_MM, (front_ox + fw) * RL_MM, yd * RL_MM)
    c.drawCentredString((front_ox + fw / 2) * RL_MM, (yd + 1.4) * RL_MM, f"{dx:.1f} mm")

    # Height on Front
    xd = front_ox - 8.5
    c.line((front_ox - 1) * RL_MM, front_oy * RL_MM, (xd - 2) * RL_MM, front_oy * RL_MM)
    c.line((front_ox - 1) * RL_MM, (front_oy + fh) * RL_MM, (xd - 2) * RL_MM, (front_oy + fh) * RL_MM)
    c.line(xd * RL_MM, front_oy * RL_MM, xd * RL_MM, (front_oy + fh) * RL_MM)
    c.saveState()
    c.translate((xd - 1.5) * RL_MM, (front_oy + fh / 2) * RL_MM)
    c.rotate(90)
    c.drawCentredString(0, 0, f"{dz:.1f} mm")
    c.restoreState()

    # Depth on Side
    yd_s = side_oy - 9.5
    c.line(side_ox * RL_MM, (side_oy - 1) * RL_MM, side_ox * RL_MM, (yd_s - 2) * RL_MM)
    c.line((side_ox + sw) * RL_MM, (side_oy - 1) * RL_MM, (side_ox + sw) * RL_MM, (yd_s - 2) * RL_MM)
    c.line(side_ox * RL_MM, yd_s * RL_MM, (side_ox + sw) * RL_MM, yd_s * RL_MM)
    c.drawCentredString((side_ox + sw / 2) * RL_MM, (yd_s + 1.4) * RL_MM, f"{dy:.1f} mm")

    # Title Block Box
    tb_x0 = margin + 2
    tb_y0 = margin + 2
    tb_w = page_w - 2 * margin - 4
    c.setFillColor(HexColor("#f8fafc"))
    c.setStrokeColor(HexColor("#111827"))
    c.setLineWidth(1.0)
    c.rect(tb_x0 * RL_MM, tb_y0 * RL_MM, tb_w * RL_MM, title_block_h * RL_MM, fill=1, stroke=1)

    col1_w = tb_w * 0.42
    col2_w = tb_w * 0.30
    col3_x = tb_x0 + col1_w + col2_w
    c.setLineWidth(0.6)
    c.line((tb_x0 + col1_w) * RL_MM, tb_y0 * RL_MM, (tb_x0 + col1_w) * RL_MM, (tb_y0 + title_block_h) * RL_MM)
    c.line(col3_x * RL_MM, tb_y0 * RL_MM, col3_x * RL_MM, (tb_y0 + title_block_h) * RL_MM)

    c.setFillColor(HexColor("#0f172a"))
    c.setFont("Helvetica-Bold", 7.5)
    c.drawString((tb_x0 + 3) * RL_MM, (tb_y0 + title_block_h - 5.5) * RL_MM, "MATERIAL & FINISH SCHEDULE")
    c.setFont("Helvetica", 6.5)
    c.setFillColor(HexColor("#334155"))
    sched_rows = _material_schedule_lines(parts, applied_materials)[:4]
    for idx, row in enumerate(sched_rows):
        ry = tb_y0 + title_block_h - 10.5 - idx * 4.6
        c.drawString((tb_x0 + 3) * RL_MM, ry * RL_MM, f"#{row['item']} {row['part']}: {row['material']} ({row['dims']})")

    area_m2 = (dx * dz) / 1_000_000.0
    area_sqft = area_m2 * 10.7639
    note = _drawing_notes(sheet_mode, area_m2, options)
    c.setFont("Helvetica", 6.2)
    c.drawString((tb_x0 + 3) * RL_MM, (tb_y0 + 3.5) * RL_MM, note[:108])

    c2x = tb_x0 + col1_w + 4.0
    c.setFillColor(HexColor("#0f172a"))
    c.setFont("Helvetica-Bold", 7.5)
    c.drawString(c2x * RL_MM, (tb_y0 + title_block_h - 5.5) * RL_MM, "3RD ANGLE PROJECTION" if projection == "third_angle" else "1ST ANGLE PROJECTION")
    c.setFont("Helvetica", 6.8)
    c.setFillColor(HexColor("#334155"))
    c.drawString(c2x * RL_MM, (tb_y0 + 21) * RL_MM, f"OVERALL: {dx:.1f} x {dy:.1f} x {dz:.1f} mm")
    c.drawString(c2x * RL_MM, (tb_y0 + 16) * RL_MM, f"FACE AREA: {area_m2:.3f} m2 ({area_sqft:.2f} ft2)")
    c.drawString(c2x * RL_MM, (tb_y0 + 11) * RL_MM, f"UNITS: MILLIMETERS | SHEET: {paper_key}")

    project_name = str(options.get("projectName") or "SpaceCrafter Project")
    dwg_no = str(options.get("drawingNumber") or "SPC-001")
    author = str(options.get("author") or "SpaceCrafter Studio")
    today_str = datetime.date.today().isoformat()
    mode_badge = _mode_label(sheet_mode)

    c.setFillColor(HexColor("#0f172a"))
    c.setFont("Helvetica-Bold", 9.5)
    c.drawString((col3_x + 4) * RL_MM, (tb_y0 + title_block_h - 6.5) * RL_MM, "SPACECRAFTER STUDIO")
    c.setFillColor(HexColor("#2563eb"))
    c.setFont("Helvetica-Bold", 7.5)
    c.drawString((col3_x + 4) * RL_MM, (tb_y0 + title_block_h - 11.5) * RL_MM, mode_badge)
    c.setFillColor(HexColor("#111827"))
    c.setFont("Helvetica-Bold", 8.5)
    c.drawString((col3_x + 4) * RL_MM, (tb_y0 + title_block_h - 18.0) * RL_MM, title[:32])
    c.setFont("Helvetica", 7)
    c.setFillColor(HexColor("#334155"))
    c.drawString((col3_x + 4) * RL_MM, (tb_y0 + title_block_h - 23.5) * RL_MM, f"PROJECT: {project_name[:30]}")
    c.drawString((col3_x + 4) * RL_MM, (tb_y0 + title_block_h - 29.0) * RL_MM, f"DWG: {dwg_no}   REV: {rev}")
    c.drawString((col3_x + 4) * RL_MM, (tb_y0 + title_block_h - 34.5) * RL_MM, f"SCALE: 1:{scale:g}   DATE: {today_str}")
    c.drawString((col3_x + 4) * RL_MM, (tb_y0 + title_block_h - 40.0) * RL_MM, f"DRAWN BY: {author[:26]}")

    c.showPage()
    c.save()

    _, meta = _build_sheet_svg_and_meta(shape, parts, options, applied_materials)
    meta["format"] = "pdf"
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
