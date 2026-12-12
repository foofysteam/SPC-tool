"""CadQuery / OpenCascade (OCP) STEP ingestion, replayable ops[], GLB & STEP export."""

from __future__ import annotations

import hashlib
import math
import os
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import cadquery as cq
import numpy as np
import shapely.geometry as sgeom
import shapely.ops as sops
from OCP.Bnd import Bnd_Box
from OCP.BRep import BRep_Tool
from OCP.BRepAdaptor import BRepAdaptor_Surface
from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepBuilderAPI import BRepBuilderAPI_GTransform, BRepBuilderAPI_Transform
from OCP.BRepGProp import BRepGProp
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.GeomAbs import GeomAbs_BSplineSurface, GeomAbs_Plane
from OCP.GeomLib import GeomLib_IsPlanarSurface
from OCP.gp import gp_Ax1, gp_Ax3, gp_Dir, gp_GTrsf, gp_Mat, gp_Pnt, gp_Trsf, gp_Vec
from OCP.GProp import GProp_GProps
from OCP.Interface import Interface_Static
from OCP.Quantity import Quantity_Color, Quantity_TOC_RGB
from OCP.STEPCAFControl import STEPCAFControl_Reader, STEPCAFControl_Writer
from OCP.STEPControl import STEPControl_AsIs, STEPControl_Reader
from OCP.TCollection import TCollection_ExtendedString
from OCP.TDataStd import TDataStd_Name
from OCP.TDF import TDF_LabelSequence
from OCP.TDocStd import TDocStd_Document
from OCP.TopAbs import TopAbs_FACE, TopAbs_REVERSED, TopAbs_SHELL, TopAbs_SOLID
from OCP.TopExp import TopExp_Explorer
from OCP.TopLoc import TopLoc_Location
from OCP.TopoDS import TopoDS, TopoDS_Compound, TopoDS_Face, TopoDS_Shape
from OCP.BRep import BRep_Builder
from OCP.XCAFDoc import XCAFDoc_ColorGen, XCAFDoc_ColorSurf, XCAFDoc_DocumentTool
from svgpathtools import parse_path
import trimesh

from .dfm import DFM_COVERAGE, validate_dfm
from .materials import (
    DEFAULT_MATERIAL_ID,
    MATERIALS,
    get_material,
    hex_to_rgba_float,
    hex_to_rgba_u8,
)

DEFAULT_FONT_PATH = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"


@dataclass
class PartRecord:
    part_id: str
    name: str
    shape: TopoDS_Shape
    material_id: str = DEFAULT_MATERIAL_ID
    custom_hex: str | None = None


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _bbox_of_shape(shape: TopoDS_Shape) -> tuple[tuple[float, float, float], tuple[float, float, float]]:
    box = Bnd_Box()
    BRepBndLib.AddOptimal_s(shape, box)
    if box.IsVoid():
        return (0.0, 0.0, 0.0), (0.0, 0.0, 0.0)
    xmin, ymin, zmin, xmax, ymax, zmax = box.Get()
    return (float(xmin), float(ymin), float(zmin)), (float(xmax), float(ymax), float(zmax))


def _volume_and_area(shape: TopoDS_Shape) -> tuple[float, float, tuple[float, float, float]]:
    vprops = GProp_GProps()
    BRepGProp.VolumeProperties_s(shape, vprops)
    vol = abs(float(vprops.Mass()))
    c = vprops.CentreOfMass()
    sprops = GProp_GProps()
    BRepGProp.SurfaceProperties_s(shape, sprops)
    area = abs(float(sprops.Mass()))
    return vol, area, (float(c.X()), float(c.Y()), float(c.Z()))


def _read_label_name(label: Any) -> str | None:
    name_attr = TDataStd_Name()
    if label.FindAttribute(TDataStd_Name.GetID_s(), name_attr):
        s = name_attr.Get().ToExtString()
        return s.strip() if s else None
    return None


def _match_closest_material(r: float, g: float, b: float) -> str:
    best_id = DEFAULT_MATERIAL_ID
    best_dist = 1e9
    for mat_id, mat in MATERIALS.items():
        mr, mg, mb, _ = hex_to_rgba_float(mat.base_color)
        d = (r - mr) ** 2 + (g - mg) ** 2 + (b - mb) ** 2
        if d < best_dist:
            best_dist = d
            best_id = mat_id
    return best_id


def load_step_parts(step_path: Path) -> tuple[list[PartRecord], str]:
    """Load a STEP file into named solid parts (normalized to mm), returning (parts, source_units)."""
    # Detect original file unit via STEPControl_Reader if available
    probe = STEPControl_Reader()
    Interface_Static.SetCVal_s("xstep.cascade.unit", "MM")
    status = probe.ReadFile(str(step_path))
    if int(status) != 1:
        raise ValueError(f"Failed to read STEP file: {step_path}")
    source_units = "unknown"
    try:
        from OCP.TColStd import TColStd_SequenceOfAsciiString

        lu = TColStd_SequenceOfAsciiString()
        au = TColStd_SequenceOfAsciiString()
        su = TColStd_SequenceOfAsciiString()
        probe.FileUnits(lu, au, su)
        aliases = {
            "millimetre": "mm", "centimetre": "cm", "metre": "m",
            "micrometre": "um", "nanometre": "nm", "kilometre": "km",
            "inch": "in", "foot": "ft", "feet": "ft", "mile": "mi",
        }
        source_names = {
            lu.Value(i).ToCString().strip().lower().replace("meter", "metre")
            for i in range(1, lu.Length() + 1)
        }
        units = {aliases.get(name, name) for name in source_names if name}
        if units:
            source_units = next(iter(units)) if len(units) == 1 else "mixed"
    except Exception:
        pass

    parts: list[PartRecord] = []
    # Try XCAF reader first to preserve names & colors
    try:
        doc = TDocStd_Document(TCollection_ExtendedString("MDTV-XCAF"))
        caf_reader = STEPCAFControl_Reader()
        caf_reader.SetColorMode(True)
        caf_reader.SetNameMode(True)
        if int(caf_reader.ReadFile(str(step_path))) == 1 and caf_reader.Transfer(doc):
            shape_tool = XCAFDoc_DocumentTool.ShapeTool_s(doc.Main())
            color_tool = XCAFDoc_DocumentTool.ColorTool_s(doc.Main())
            free_labels = TDF_LabelSequence()
            shape_tool.GetFreeShapes(free_labels)
            solids_seen: list[tuple[str, TopoDS_Shape, str]] = []

            def _color_for_shape(shp: TopoDS_Shape, fallback: str | None) -> str | None:
                qcol = Quantity_Color()
                if color_tool.GetColor(shp, XCAFDoc_ColorSurf, qcol) or color_tool.GetColor(
                    shp, XCAFDoc_ColorGen, qcol
                ):
                    return _match_closest_material(qcol.Red(), qcol.Green(), qcol.Blue())
                return fallback

            def collect_label(
                lbl: Any, inherited_name: str | None = None, inherited_mat: str | None = None
            ) -> None:
                lbl_name = _read_label_name(lbl) or inherited_name
                lbl_shape = shape_tool.GetShape_s(lbl)
                mat_id = _color_for_shape(lbl_shape, inherited_mat) if not lbl_shape.IsNull() else inherited_mat

                if shape_tool.IsAssembly_s(lbl):
                    comps = TDF_LabelSequence()
                    shape_tool.GetComponents_s(lbl, comps)
                    for idx in range(1, comps.Length() + 1):
                        comp_lbl = comps.Value(idx)
                        ref_lbl = comp_lbl
                        from OCP.TDF import TDF_Label

                        target_lbl = TDF_Label()
                        if shape_tool.GetReferredShape_s(comp_lbl, target_lbl):
                            ref_lbl = target_lbl
                        comp_name = _read_label_name(comp_lbl) or _read_label_name(ref_lbl) or lbl_name
                        loc = shape_tool.GetLocation_s(comp_lbl)
                        sub_shape = shape_tool.GetShape_s(ref_lbl)
                        if not sub_shape.IsNull():
                            comp_mat = _color_for_shape(sub_shape, mat_id)
                            exp = TopExp_Explorer(sub_shape, TopAbs_SOLID)
                            found_solid = False
                            while exp.More():
                                s = TopoDS.Solid_s(exp.Current())
                                sol_mat = _color_for_shape(s, comp_mat)
                                if not loc.IsIdentity():
                                    s = BRepBuilderAPI_Transform(s, loc.Transformation(), True).Shape()
                                solids_seen.append(
                                    (
                                        comp_name or f"Part {len(solids_seen) + 1}",
                                        s,
                                        sol_mat or DEFAULT_MATERIAL_ID,
                                    )
                                )
                                found_solid = True
                                exp.Next()
                            if not found_solid and shape_tool.IsAssembly_s(ref_lbl):
                                collect_label(ref_lbl, comp_name, comp_mat)
                else:
                    if not lbl_shape.IsNull():
                        exp = TopExp_Explorer(lbl_shape, TopAbs_SOLID)
                        while exp.More():
                            sol = TopoDS.Solid_s(exp.Current())
                            sol_mat = _color_for_shape(sol, mat_id)
                            solids_seen.append(
                                (
                                    lbl_name or f"Part {len(solids_seen) + 1}",
                                    sol,
                                    sol_mat or DEFAULT_MATERIAL_ID,
                                )
                            )
                            exp.Next()

            for i in range(1, free_labels.Length() + 1):
                collect_label(free_labels.Value(i))

            if solids_seen:
                for idx, (pname, s, mid) in enumerate(solids_seen):
                    parts.append(PartRecord(part_id=f"part_{idx}", name=pname, shape=s, material_id=mid))
                return parts, source_units
    except Exception:
        parts = []

    # Fallback: plain STEPControl_Reader
    probe.TransferRoots()
    shape = probe.OneShape()
    if shape.IsNull():
        raise ValueError("STEP file contains no transferable geometry")

    exp = TopExp_Explorer(shape, TopAbs_SOLID)
    idx = 0
    while exp.More():
        sol = TopoDS.Solid_s(exp.Current())
        parts.append(PartRecord(part_id=f"part_{idx}", name=f"Part {idx + 1}", shape=sol))
        idx += 1
        exp.Next()

    if not parts:
        exp_sh = TopExp_Explorer(shape, TopAbs_SHELL)
        while exp_sh.More():
            sh = TopoDS.Shell_s(exp_sh.Current())
            parts.append(PartRecord(part_id=f"part_{idx}", name=f"Shell {idx + 1}", shape=sh))
            idx += 1
            exp_sh.Next()

    if not parts:
        parts.append(PartRecord(part_id="part_0", name="Part 1", shape=shape))

    return parts, source_units


def _planar_face_axes(face: TopoDS_Face) -> gp_Ax3 | None:
    adaptor = BRepAdaptor_Surface(face, True)
    if adaptor.GetType() == GeomAbs_Plane:
        return adaptor.Plane().Position()
    # OCCT's general (nonuniform) transform represents even flat faces as
    # B-splines. Recover a frame only after proving the whole surface is planar.
    if adaptor.GetType() != GeomAbs_BSplineSurface:
        return None
    planar = GeomLib_IsPlanarSurface(BRep_Tool.Surface_s(face))
    if not planar.IsPlanar():
        return None
    point, du, dv = gp_Pnt(), gp_Vec(), gp_Vec()
    adaptor.D1(
        (adaptor.FirstUParameter() + adaptor.LastUParameter()) / 2,
        (adaptor.FirstVParameter() + adaptor.LastVParameter()) / 2,
        point,
        du,
        dv,
    )
    cross = du.Crossed(dv)
    if cross.SquareMagnitude() == 0:
        return None
    normal = planar.Plan().Axis().Direction()
    if normal.Dot(gp_Dir(cross)) < 0:
        normal.Reverse()
    return gp_Ax3(point, normal, gp_Dir(du))


def _extract_planar_faces_for_part(part: PartRecord) -> tuple[list[dict[str, Any]], list[tuple[str, TopoDS_Shape, bool]]]:
    """Return (planar_face_metadata, [(face_id_or_bucket, TopoDS_Face, is_planar), ...])."""
    planar_raw: list[tuple[tuple[float, ...], dict[str, Any], TopoDS_Shape]] = []
    nonplanar_faces: list[TopoDS_Shape] = []

    exp = TopExp_Explorer(part.shape, TopAbs_FACE)
    while exp.More():
        face = TopoDS.Face_s(exp.Current())
        ax3 = _planar_face_axes(face)
        if ax3 is not None:
            n_dir = ax3.Direction()
            x_dir = ax3.XDirection()
            nx, ny, nz = float(n_dir.X()), float(n_dir.Y()), float(n_dir.Z())
            if face.Orientation() == TopAbs_REVERSED:
                nx, ny, nz = -nx, -ny, -nz

            ux, uy, uz = float(x_dir.X()), float(x_dir.Y()), float(x_dir.Z())
            # Compute vAxis = normal x uAxis (right-handed frame with outward normal)
            vx = ny * uz - nz * uy
            vy = nz * ux - nx * uz
            vz = nx * uy - ny * ux
            vlen = math.sqrt(vx * vx + vy * vy + vz * vz)
            if vlen < 1e-8:
                # Recompute orthogonal basis if needed
                ref = (1.0, 0.0, 0.0) if abs(nx) < 0.9 else (0.0, 1.0, 0.0)
                ux = ref[1] * nz - ref[2] * ny
                uy = ref[2] * nx - ref[0] * nz
                uz = ref[0] * ny - ref[1] * nx
                ulen = math.sqrt(ux * ux + uy * uy + uz * uz)
                ux, uy, uz = ux / ulen, uy / ulen, uz / ulen
                vx = ny * uz - nz * uy
                vy = nz * ux - nx * uz
                vz = nx * uy - ny * ux
            else:
                vx, vy, vz = vx / vlen, vy / vlen, vz / vlen

            sprops = GProp_GProps()
            BRepGProp.SurfaceProperties_s(face, sprops)
            area = abs(float(sprops.Mass()))
            c = sprops.CentreOfMass()
            cx, cy, cz = float(c.X()), float(c.Y()), float(c.Z())

            # Project face bbox corners or triangulated vertices onto (uAxis, vAxis) centered at centroid
            loc = TopLoc_Location()
            BRepMesh_IncrementalMesh(face, 0.5, False, 0.5, True)
            tri = BRep_Tool.Triangulation_s(face, loc)
            us: list[float] = []
            vs: list[float] = []
            if tri is not None and tri.NbNodes() > 0:
                tr = loc.Transformation()
                for ni in range(1, tri.NbNodes() + 1):
                    p = tri.Node(ni).Transformed(tr)
                    dx = float(p.X()) - cx
                    dy = float(p.Y()) - cy
                    dz = float(p.Z()) - cz
                    us.append(dx * ux + dy * uy + dz * uz)
                    vs.append(dx * vx + dy * vy + dz * vz)
            else:
                bmin, bmax = _bbox_of_shape(face)
                for px in (bmin[0], bmax[0]):
                    for py in (bmin[1], bmax[1]):
                        for pz in (bmin[2], bmax[2]):
                            dx, dy, dz = px - cx, py - cy, pz - cz
                            us.append(dx * ux + dy * uy + dz * uz)
                            vs.append(dx * vx + dy * vy + dz * vz)

            min_u, max_u = (min(us), max(us)) if us else (-10.0, 10.0)
            min_v, max_v = (min(vs), max(vs)) if vs else (-10.0, 10.0)

            sort_key = (
                -round(area, 2),
                -round(nz, 3),
                -round(ny, 3),
                -round(nx, 3),
                -round(cz, 2),
                -round(cy, 2),
                -round(cx, 2),
            )
            meta = {
                "partId": part.part_id,
                "normal": [round(nx, 5), round(ny, 5), round(nz, 5)],
                "origin": [round(cx, 4), round(cy, 4), round(cz, 4)],
                "uAxis": [round(ux, 5), round(uy, 5), round(uz, 5)],
                "vAxis": [round(vx, 5), round(vy, 5), round(vz, 5)],
                "areaMm2": round(area, 3),
                "centroid": [round(cx, 4), round(cy, 4), round(cz, 4)],
                "bounds2d": {
                    "uMin": round(min_u, 3),
                    "uMax": round(max_u, 3),
                    "vMin": round(min_v, 3),
                    "vMax": round(max_v, 3),
                    "width": round(max_u - min_u, 3),
                    "height": round(max_v - min_v, 3),
                },
            }
            planar_raw.append((sort_key, meta, face))
        else:
            nonplanar_faces.append(face)
        exp.Next()

    planar_raw.sort(key=lambda item: item[0])
    planar_metas: list[dict[str, Any]] = []
    face_shapes: list[tuple[str, TopoDS_Shape, bool]] = []

    for idx, (_key, meta, fshape) in enumerate(planar_raw):
        fid = f"{part.part_id}_face_{idx}"
        meta["faceId"] = fid
        planar_metas.append(meta)
        face_shapes.append((fid, fshape, True))

    for idx, fshape in enumerate(nonplanar_faces):
        fid = f"{part.part_id}_curved_{idx}"
        face_shapes.append((fid, fshape, False))

    return planar_metas, face_shapes


def _triangulate_face(face: TopoDS_Shape, scale_to_meters: float = 0.001) -> tuple[np.ndarray, np.ndarray] | None:
    loc = TopLoc_Location()
    tri = BRep_Tool.Triangulation_s(face, loc)
    if tri is None or tri.NbNodes() == 0 or tri.NbTriangles() == 0:
        return None
    tr = loc.Transformation()
    verts = np.empty((tri.NbNodes(), 3), dtype=np.float64)
    for i in range(1, tri.NbNodes() + 1):
        p = tri.Node(i).Transformed(tr)
        verts[i - 1, 0] = p.X() * scale_to_meters
        verts[i - 1, 1] = p.Y() * scale_to_meters
        verts[i - 1, 2] = p.Z() * scale_to_meters

    reversed_ori = face.Orientation() == TopAbs_REVERSED
    tris = np.empty((tri.NbTriangles(), 3), dtype=np.int64)
    for i in range(1, tri.NbTriangles() + 1):
        t = tri.Triangle(i)
        n1, n2, n3 = t.Get()
        if reversed_ori:
            tris[i - 1] = [n1 - 1, n3 - 1, n2 - 1]
        else:
            tris[i - 1] = [n1 - 1, n2 - 1, n3 - 1]
    return verts, tris


def _make_pbr_material(material_id: str, custom_hex: str | None = None) -> trimesh.visual.material.PBRMaterial:
    mat = get_material(material_id)
    base_hex = custom_hex or mat.base_color
    alpha = 0.65 if mat.transmission > 0.5 else 1.0
    rgba = hex_to_rgba_float(base_hex, alpha=alpha)
    kwargs: dict[str, Any] = {
        "name": f"mat_{mat.id}",
        "baseColorFactor": rgba,
        "metallicFactor": float(mat.metallic),
        "roughnessFactor": float(mat.roughness),
    }
    if mat.emissive_color:
        er, eg, eb, _ = hex_to_rgba_float(mat.emissive_color)
        kwargs["emissiveFactor"] = [er, eg, eb]
    if mat.transmission > 0.5:
        kwargs["alphaMode"] = "BLEND"
    return trimesh.visual.material.PBRMaterial(**kwargs)


def export_parts_to_glb(
    parts: list[PartRecord],
    face_shapes_by_part: dict[str, list[tuple[str, TopoDS_Shape, bool]]],
    applied_materials: dict[str, dict[str, Any]],
    glb_path: Path,
    linear_deflection: float = 0.25,
) -> None:
    scene = trimesh.Scene()
    mat_cache: dict[tuple[str, str | None], trimesh.visual.material.PBRMaterial] = {}

    for part in parts:
        BRepMesh_IncrementalMesh(part.shape, linear_deflection, False, 0.35, True)
        p_mat_entry = applied_materials.get(f"part:{part.part_id}")
        part_mat_id = p_mat_entry["materialId"] if p_mat_entry else part.material_id
        part_hex = p_mat_entry.get("customHex") if p_mat_entry else part.custom_hex

        curved_verts: list[np.ndarray] = []
        curved_tris: list[np.ndarray] = []
        curved_offset = 0

        for fid, fshape, is_planar in face_shapes_by_part.get(part.part_id, []):
            tri_res = _triangulate_face(fshape)
            if tri_res is None:
                continue
            verts, tris = tri_res
            f_mat_entry = applied_materials.get(f"face:{fid}")
            if is_planar or f_mat_entry is not None:
                mat_id = f_mat_entry["materialId"] if f_mat_entry else part_mat_id
                custom_hex = f_mat_entry.get("customHex") if f_mat_entry else part_hex
                key = (mat_id, custom_hex)
                if key not in mat_cache:
                    mat_cache[key] = _make_pbr_material(mat_id, custom_hex)
                mesh = trimesh.Trimesh(vertices=verts, faces=tris, process=False)
                mesh.visual = trimesh.visual.TextureVisuals(material=mat_cache[key])
                mesh.metadata = {
                    "partId": part.part_id,
                    "faceId": fid,
                    "isPlanar": is_planar,
                    "materialId": mat_id,
                }
                node_name = f"{part.part_id}__{fid}"
                scene.add_geometry(mesh, node_name=node_name, geom_name=node_name)
            else:
                curved_verts.append(verts)
                curved_tris.append(tris + curved_offset)
                curved_offset += len(verts)

        if curved_verts:
            key = (part_mat_id, part_hex)
            if key not in mat_cache:
                mat_cache[key] = _make_pbr_material(part_mat_id, part_hex)
            c_mesh = trimesh.Trimesh(
                vertices=np.vstack(curved_verts),
                faces=np.vstack(curved_tris),
                process=False,
            )
            c_mesh.visual = trimesh.visual.TextureVisuals(material=mat_cache[key])
            c_mesh.metadata = {
                "partId": part.part_id,
                "faceId": f"{part.part_id}_curved",
                "isPlanar": False,
                "materialId": part_mat_id,
            }
            node_name = f"{part.part_id}__{part.part_id}_curved"
            scene.add_geometry(c_mesh, node_name=node_name, geom_name=node_name)

    glb_path.parent.mkdir(parents=True, exist_ok=True)
    glb_bytes = scene.export(file_type="glb")
    glb_path.write_bytes(glb_bytes)


def export_parts_to_step(
    parts: list[PartRecord],
    applied_materials: dict[str, dict[str, Any]],
    step_path: Path,
) -> None:
    """Export modified parts to a valid AP214 STEP file preserving part names & material colors."""
    Interface_Static.SetCVal_s("write.step.unit", "MM")
    doc = TDocStd_Document(TCollection_ExtendedString("MDTV-XCAF"))
    shape_tool = XCAFDoc_DocumentTool.ShapeTool_s(doc.Main())
    color_tool = XCAFDoc_DocumentTool.ColorTool_s(doc.Main())

    for part in parts:
        p_entry = applied_materials.get(f"part:{part.part_id}")
        mat_id = p_entry["materialId"] if p_entry else part.material_id
        custom_hex = p_entry.get("customHex") if p_entry else part.custom_hex
        mat = get_material(mat_id)
        r, g, b, _ = hex_to_rgba_float(custom_hex or mat.base_color)
        label = shape_tool.AddShape(part.shape, False)
        TDataStd_Name.Set_s(label, TCollection_ExtendedString(part.name))
        color_tool.SetColor(label, Quantity_Color(r, g, b, Quantity_TOC_RGB), XCAFDoc_ColorGen)

    writer = STEPCAFControl_Writer()
    writer.SetColorMode(True)
    writer.SetNameMode(True)
    writer.Transfer(doc, STEPControl_AsIs)
    step_path.parent.mkdir(parents=True, exist_ok=True)
    status = writer.Write(str(step_path))
    if int(status) != 1:
        raise RuntimeError(f"Failed to write STEP file: {step_path}")


def _rounded_rect_face(plane: cq.Plane, u: float, v: float, w: float, h: float, r: float) -> cq.Shape:
    r = min(max(0.0, r), min(w, h) * 0.49)
    wp = cq.Workplane(plane).center(u, v)
    if r <= 0.05:
        wire = wp.rect(w, h).val()
    else:
        hw, hh = w / 2.0, h / 2.0
        wire = (
            wp.moveTo(-hw + r, -hh)
            .lineTo(hw - r, -hh)
            .threePointArc((hw - r + r * 0.70710678, -hh + r - r * 0.70710678), (hw, -hh + r))
            .lineTo(hw, hh - r)
            .threePointArc((hw - r + r * 0.70710678, hh - r + r * 0.70710678), (hw - r, hh))
            .lineTo(-hw + r, hh)
            .threePointArc((-hw + r - r * 0.70710678, hh - r + r * 0.70710678), (-hw, hh - r))
            .lineTo(-hw, -hh + r)
            .threePointArc((-hw + r - r * 0.70710678, -hh + r - r * 0.70710678), (-hw + r, -hh))
            .close()
            .val()
        )
    return cq.Face.makeFromWires(wire)


def _svg_to_shapely_polygons(svg_content: str, target_width_mm: float = 60.0) -> list[sgeom.Polygon]:
    """Parse SVG elements into sanitized, Y-flipped Shapely polygons scaled to target_width_mm."""
    root = ET.fromstring(svg_content.strip())
    raw_polys: list[sgeom.Polygon] = []

    def add_ring(pts: list[tuple[float, float]]) -> None:
        if len(pts) < 3:
            return
        if pts[0] != pts[-1]:
            pts = pts + [pts[0]]
        poly = sgeom.Polygon(pts)
        if not poly.is_valid:
            poly = poly.buffer(0)
        if poly.is_empty:
            return
        if isinstance(poly, sgeom.MultiPolygon):
            for p in poly.geoms:
                if p.area > 1e-4:
                    raw_polys.append(p)
        elif isinstance(poly, sgeom.Polygon) and poly.area > 1e-4:
            raw_polys.append(poly)

    for elem in root.iter():
        tag = elem.tag.split("}")[-1].lower()
        if tag == "path":
            d = elem.attrib.get("d", "").strip()
            if not d:
                continue
            path = parse_path(d)
            for sub in path.continuous_subpaths():
                pts: list[tuple[float, float]] = []
                for seg in sub:
                    steps = max(4, min(32, int(math.ceil(seg.length() / 2.0))))
                    for i in range(steps):
                        pt = seg.point(i / steps)
                        pts.append((float(pt.real), -float(pt.imag)))
                end_pt = sub.end
                pts.append((float(end_pt.real), -float(end_pt.imag)))
                add_ring(pts)
        elif tag == "rect":
            x = float(elem.attrib.get("x", 0))
            y = float(elem.attrib.get("y", 0))
            w = float(elem.attrib.get("width", 0))
            h = float(elem.attrib.get("height", 0))
            if w > 0 and h > 0:
                add_ring([(x, -y), (x + w, -y), (x + w, -(y + h)), (x, -(y + h))])
        elif tag == "circle":
            cx = float(elem.attrib.get("cx", 0))
            cy = float(elem.attrib.get("cy", 0))
            r = float(elem.attrib.get("r", 0))
            if r > 0:
                pts = [
                    (cx + r * math.cos(2 * math.pi * k / 32), -(cy + r * math.sin(2 * math.pi * k / 32)))
                    for k in range(32)
                ]
                add_ring(pts)
        elif tag in ("polygon", "polyline"):
            raw = elem.attrib.get("points", "").replace(",", " ").split()
            nums = [float(v) for v in raw]
            pts = [(nums[i], -nums[i + 1]) for i in range(0, len(nums) - 1, 2)]
            add_ring(pts)

    if not raw_polys:
        raise ValueError("SVG contains no valid closed vector shapes")

    # Apply even-odd XOR so nested subpaths (e.g. letter holes) become true interior holes
    merged = raw_polys[0]
    for p in raw_polys[1:]:
        merged = merged.symmetric_difference(p)
    if not merged.is_valid:
        merged = merged.buffer(0)

    minx, miny, maxx, maxy = merged.bounds
    src_w = max(maxx - minx, 1e-6)
    cx = (minx + maxx) / 2.0
    cy = (miny + maxy) / 2.0
    scale = target_width_mm / src_w

    from shapely import affinity

    centered = affinity.translate(merged, xoff=-cx, yoff=-cy)
    scaled = affinity.scale(centered, xfact=scale, yfact=scale, origin=(0, 0))

    if isinstance(scaled, sgeom.Polygon):
        return [scaled]
    if isinstance(scaled, sgeom.MultiPolygon):
        return [p for p in scaled.geoms if p.area > 1e-3]
    if isinstance(scaled, sgeom.GeometryCollection):
        return [g for g in scaled.geoms if isinstance(g, sgeom.Polygon) and g.area > 1e-3]
    return []


def _shapely_poly_to_cq_face(plane: cq.Plane, poly: sgeom.Polygon, u_off: float, v_off: float, rot_deg: float = 0.0) -> cq.Face:
    from shapely import affinity

    if abs(rot_deg) > 1e-6:
        poly = affinity.rotate(poly, rot_deg, origin=(0, 0))
    poly = affinity.translate(poly, xoff=u_off, yoff=v_off)

    def ring_to_wire(coords: Any) -> cq.Wire:
        pts_2d = [(float(x), float(y)) for x, y in list(coords)[:-1]]
        pts_3d = [plane.toWorldCoords((px, py, 0.0)) for px, py in pts_2d]
        return cq.Wire.makePolygon(pts_3d + [pts_3d[0]])

    outer_wire = ring_to_wire(poly.exterior.coords)
    hole_wires = [ring_to_wire(interior.coords) for interior in poly.interiors]
    return cq.Face.makeFromWires(outer_wire, hole_wires)


def _apply_scale_op(parts: list[PartRecord], op: dict[str, Any]) -> list[PartRecord]:
    compound = _compound_from_parts(parts)
    bmin, bmax = _bbox_of_shape(compound)
    dx = max(bmax[0] - bmin[0], 1e-6)
    dy = max(bmax[1] - bmin[1], 1e-6)
    dz = max(bmax[2] - bmin[2], 1e-6)
    cx = (bmin[0] + bmax[0]) / 2.0
    cy = (bmin[1] + bmax[1]) / 2.0
    cz = (bmin[2] + bmax[2]) / 2.0

    mode = op.get("mode", "uniform")
    if mode == "uniform":
        f = float(op.get("factor", 1.0))
        sx = sy = sz = f
    elif mode == "axis":
        sx, sy, sz = (float(op.get(key, 1.0)) for key in ("fx", "fy", "fz"))
    elif mode == "target_dims":
        sx, sy, sz = (
            float(op[key]) / size if key in op else 1.0
            for key, size in zip(("targetX", "targetY", "targetZ"), (dx, dy, dz))
        )
    elif mode == "dimensions":
        # Backwards compatibility for callers of the legacy Python worker.
        t = op.get("targetDimensionsMm") or {}
        lock = bool(op.get("lockAspect", True))
        rx = float(t["x"]) / dx if t.get("x") else None
        ry = float(t["y"]) / dy if t.get("y") else None
        rz = float(t["z"]) / dz if t.get("z") else None
        if lock:
            f = rx or ry or rz or 1.0
            sx = sy = sz = max(0.01, f)
        else:
            sx = max(0.01, rx if rx is not None else 1.0)
            sy = max(0.01, ry if ry is not None else 1.0)
            sz = max(0.01, rz if rz is not None else 1.0)
    else:
        raise ValueError(f"Unsupported scale mode: {mode}")

    if not all(math.isfinite(f) and f > 0 for f in (sx, sy, sz)):
        raise ValueError("CAD scale factors must be positive finite numbers")

    is_uniform = math.isclose(sx, sy, rel_tol=1e-10) and math.isclose(sy, sz, rel_tol=1e-10)
    new_parts: list[PartRecord] = []
    for p in parts:
        # Translate to origin, scale, translate back
        t1 = gp_Trsf()
        t1.SetTranslation(gp_Vec(-cx, -cy, -cz))
        s1 = BRepBuilderAPI_Transform(p.shape, t1, True).Shape()

        if is_uniform:
            ts = gp_Trsf()
            ts.SetScale(gp_Pnt(0, 0, 0), sx)
            s2 = BRepBuilderAPI_Transform(s1, ts, True).Shape()
        else:
            gtr = gp_GTrsf()
            gtr.SetVectorialPart(gp_Mat(sx, 0, 0, 0, sy, 0, 0, 0, sz))
            s2 = BRepBuilderAPI_GTransform(s1, gtr, True).Shape()

        t2 = gp_Trsf()
        t2.SetTranslation(gp_Vec(cx, cy, cz))
        s3 = BRepBuilderAPI_Transform(s2, t2, True).Shape()
        new_parts.append(
            PartRecord(
                part_id=p.part_id,
                name=p.name,
                shape=s3,
                material_id=p.material_id,
                custom_hex=p.custom_hex,
            )
        )
    return new_parts


def _compound_from_parts(parts: list[PartRecord]) -> TopoDS_Shape:
    comp = TopoDS_Compound()
    builder = BRep_Builder()
    builder.MakeCompound(comp)
    for p in parts:
        builder.Add(comp, p.shape)
    return comp


def _find_face_in_parts(
    parts: list[PartRecord], face_id: str, part_id: str | None = None
) -> tuple[PartRecord, dict[str, Any]]:
    for part in parts:
        if part_id is not None and part.part_id != part_id:
            continue
        p_faces, _ = _extract_planar_faces_for_part(part)
        for fm in p_faces:
            if fm["faceId"] == face_id:
                return part, fm
    scope = f" on part '{part_id}'" if part_id is not None else ""
    raise ValueError(f"Planar face '{face_id}' not found{scope} in current geometry")


def _apply_cutout_op(parts: list[PartRecord], op: dict[str, Any]) -> list[PartRecord]:
    face_id = op["faceId"]
    part, fm = _find_face_in_parts(parts, face_id, op.get("partId"))
    nx, ny, nz = fm["normal"]

    bmin, bmax = _bbox_of_shape(part.shape)
    part_max_dim = max(bmax[0] - bmin[0], bmax[1] - bmin[1], bmax[2] - bmin[2], 10.0)

    through_all = op.get("throughAll", op.get("depthMode", "through_all") == "through_all")
    cut_depth = part_max_dim * 2.0 + 20.0 if through_all else float(op.get("depthMm", 5.0))
    if not math.isfinite(cut_depth) or cut_depth <= 0:
        raise ValueError("CAD cut depth must be positive and finite")

    u = float(op.get("xMm", op.get("uMm", 0.0)))
    v = float(op.get("yMm", op.get("vMm", 0.0)))
    shape_kind = op.get("shape", "circle")

    # Build cutter solid(s) extending slightly past +normal (0.5mm) and cut_depth along -normal
    cut_offset = 0.5
    total_ext = cut_depth + cut_offset
    extrude_vec = cq.Vector(-nx * total_ext, -ny * total_ext, -nz * total_ext)
    start_plane = cq.Plane(
        origin=cq.Vector(
            fm["origin"][0] + nx * cut_offset,
            fm["origin"][1] + ny * cut_offset,
            fm["origin"][2] + nz * cut_offset,
        ),
        xDir=cq.Vector(*fm["uAxis"]),
        normal=cq.Vector(nx, ny, nz),
    )

    cutter_solids: list[TopoDS_Shape] = []
    if shape_kind == "circle":
        r = float(op.get("diameterMm", 10.0)) / 2.0
        solid = cq.Workplane(start_plane).center(u, v).circle(r).extrude(-total_ext).val().wrapped
        cutter_solids.append(solid)
    elif shape_kind == "rect":
        w = float(op.get("widthMm", 20.0))
        h = float(op.get("heightMm", 20.0))
        solid = cq.Workplane(start_plane).center(u, v).rect(w, h).extrude(-total_ext).val().wrapped
        cutter_solids.append(solid)
    elif shape_kind in ("rounded_rect", "slot"):
        w = float(op.get("lengthMm", op.get("widthMm", 30.0)) if shape_kind == "slot" else op.get("widthMm", 30.0))
        h = float(op.get("heightMm", 12.0))
        cr = min(w, h) / 2.0 * 0.98 if shape_kind == "slot" else float(op.get("cornerRadiusMm", 3.0))
        face2d = _rounded_rect_face(start_plane, u, v, w, h, cr)
        solid = cq.Solid.extrudeLinear(face2d, extrude_vec).wrapped
        cutter_solids.append(solid)
    elif shape_kind == "hole_pattern":
        r = float(op.get("diameterMm", 6.0)) / 2.0
        rows = max(1, int(op.get("rows", 2)))
        cols = max(1, int(op.get("cols", 2)))
        sx = float(op.get("pitchXMm", op.get("spacingXMm", 40.0)))
        sy = float(op.get("pitchYMm", op.get("spacingYMm", 40.0)))
        wp = cq.Workplane(start_plane)
        pts = [
            (
                u + (c - (cols - 1) / 2.0) * sx,
                v + (row - (rows - 1) / 2.0) * sy,
            )
            for row in range(rows)
            for c in range(cols)
        ]
        solid = wp.pushPoints(pts).circle(r).extrude(-total_ext).val().wrapped
        cutter_solids.append(solid)
    elif shape_kind == "svg":
        svg_str = op.get("svgContent") or ""
        w = max(1.0, float(op.get("widthMm", 40.0)))
        polys = _svg_to_shapely_polygons(svg_str, target_width_mm=w)
        for poly in polys:
            f2d = _shapely_poly_to_cq_face(start_plane, poly, u, v)
            cutter_solids.append(cq.Solid.extrudeLinear(f2d, extrude_vec).wrapped)
    else:
        raise ValueError(f"Unsupported cutout shape: {shape_kind}")

    current = part.shape
    for c_solid in cutter_solids:
        cut_api = BRepAlgoAPI_Cut(current, c_solid)
        cut_api.Build()
        if not cut_api.IsDone():
            raise RuntimeError(f"Boolean cutout failed on face '{face_id}'")
        current = cut_api.Shape()

    return [
        PartRecord(
            part_id=p.part_id,
            name=p.name,
            shape=current if p.part_id == part.part_id else p.shape,
            material_id=p.material_id,
            custom_hex=p.custom_hex,
        )
        for p in parts
    ]


def _rotate_shape_around_axis(shape: TopoDS_Shape, origin: tuple[float, float, float], normal: tuple[float, float, float], deg: float) -> TopoDS_Shape:
    if abs(deg) < 1e-6:
        return shape
    tr = gp_Trsf()
    tr.SetRotation(gp_Ax1(gp_Pnt(*origin), gp_Dir(*normal)), math.radians(deg))
    return BRepBuilderAPI_Transform(shape, tr, True).Shape()


def _apply_artwork_op(
    parts: list[PartRecord],
    op: dict[str, Any],
    uv_decals: list[dict[str, Any]],
) -> list[PartRecord]:
    face_id = op["faceId"]
    part, fm = _find_face_in_parts(parts, face_id, op.get("partId"))
    mode = op.get("mode", "emboss")
    source_type = op.get("source", op.get("sourceType", "text"))
    u = float(op.get("xMm", op.get("uMm", 0.0)))
    v = float(op.get("yMm", op.get("vMm", 0.0)))
    font_size = float(op.get("fontSizeMm", 40.0))
    if mode == "uv_decal":
        uv_decals.append(
            {
                "opId": op.get("id") or f"uv_decal_{len(uv_decals) + 1}",
                "partId": part.part_id,
                "faceId": face_id,
                "source": source_type,
                "text": op.get("text"),
                "xMm": u,
                "yMm": v,
                "fontSizeMm": font_size,
                "materialId": op.get("materialId") or part.material_id,
                **({"customHex": op["customHex"]} if op.get("customHex") else {}),
            }
        )
        return parts

    nx, ny, nz = fm["normal"]
    ox, oy, oz = fm["origin"]
    ux, uy, uz = fm["uAxis"]
    vx, vy, vz = fm["vAxis"]
    rot_deg = float(op.get("rotationDeg", 0.0))
    depth = float(op.get("depthMm", 3.0))
    standoff = max(0.0, float(op.get("standoffMm", 0.0)))

    # Anchor plane based on mode:
    # - emboss: start -0.15 mm inside face so fuse is watertight
    # - deboss: start +0.2 mm outside face and cut -(depth + 0.2)
    # - mounted_layer: start +standoff mm outside face as a separate solid
    if mode == "emboss":
        z_offset = -0.15
        ext_dist = depth + 0.15
    elif mode == "deboss":
        z_offset = 0.2
        ext_dist = -(depth + 0.2)
    elif mode == "mounted_layer":
        z_offset = standoff
        ext_dist = depth
    else:
        raise ValueError(f"Unsupported artwork mode: {mode}")

    work_plane = cq.Plane(
        origin=cq.Vector(ox + nx * z_offset, oy + ny * z_offset, oz + nz * z_offset),
        xDir=cq.Vector(ux, uy, uz),
        normal=cq.Vector(nx, ny, nz),
    )

    artwork_solids: list[TopoDS_Shape] = []
    if source_type == "text":
        text_val = (op.get("text") or "SPACECRAFTER").strip() or "SPC"
        font_path = DEFAULT_FONT_PATH if os.path.exists(DEFAULT_FONT_PATH) else "Arial"
        text_wp = (
            cq.Workplane(work_plane)
            .center(u, v)
            .text(
                text_val,
                fontsize=font_size,
                distance=ext_dist,
                fontPath=font_path if os.path.exists(font_path) else None,
                font="Sans" if not os.path.exists(font_path) else None,
                combine=False,
            )
        )
        rot_origin = (
            ox + ux * u + vx * v,
            oy + uy * u + vy * v,
            oz + uz * u + vz * v,
        )
        for sol in text_wp.solids().vals():
            artwork_solids.append(_rotate_shape_around_axis(sol.wrapped, rot_origin, (nx, ny, nz), rot_deg))
    elif source_type == "svg":
        svg_str = op.get("svgContent") or ""
        target_w = float(op.get("widthMm", op.get("targetWidthMm", 80.0)))
        polys = _svg_to_shapely_polygons(svg_str, target_width_mm=target_w)
        ext_vec = cq.Vector(nx * ext_dist, ny * ext_dist, nz * ext_dist)
        for poly in polys:
            f2d = _shapely_poly_to_cq_face(work_plane, poly, u, v, rot_deg=rot_deg)
            artwork_solids.append(cq.Solid.extrudeLinear(f2d, ext_vec).wrapped)
    else:
        raise ValueError(f"Unsupported artwork sourceType: {source_type}")

    if not artwork_solids:
        return parts

    if mode == "mounted_layer":
        mounted_mat = op.get("materialId") or "frosted_opal_acrylic"
        compound = TopoDS_Compound()
        builder = BRep_Builder()
        builder.MakeCompound(compound)
        for s in artwork_solids:
            builder.Add(compound, s)
        # Store each mounted letter/element or compound as a new PartRecord
        new_id = f"part_{len(parts)}"
        label = op.get("label") or (op.get("text") if source_type == "text" else "Mounted SVG Layer")
        return parts + [
            PartRecord(
                part_id=new_id,
                name=str(label)[:48],
                shape=compound,
                material_id=mounted_mat,
            )
        ]

    current = part.shape
    for art_sol in artwork_solids:
        if mode == "emboss":
            api = BRepAlgoAPI_Fuse(current, art_sol)
        else:
            api = BRepAlgoAPI_Cut(current, art_sol)
        api.Build()
        if not api.IsDone():
            raise RuntimeError(f"Boolean artwork '{mode}' failed on face '{face_id}'")
        current = api.Shape()

    return [
        PartRecord(
            part_id=p.part_id,
            name=p.name,
            shape=current if p.part_id == part.part_id else p.shape,
            material_id=p.material_id,
            custom_hex=p.custom_hex,
        )
        for p in parts
    ]


def build_metadata_and_glb(
    parts: list[PartRecord],
    applied_materials: dict[str, dict[str, Any]],
    ops: list[dict[str, Any]],
    source_units: str,
    glb_path: Path,
    uv_decals: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    planar_faces_all: list[dict[str, Any]] = []
    face_shapes_by_part: dict[str, list[tuple[str, TopoDS_Shape, bool]]] = {}
    parts_meta: list[dict[str, Any]] = []

    for part in parts:
        p_faces, f_shapes = _extract_planar_faces_for_part(part)
        planar_faces_all.extend(p_faces)
        face_shapes_by_part[part.part_id] = f_shapes
        pmin, pmax = _bbox_of_shape(part.shape)
        vol, p_area, centroid = _volume_and_area(part.shape)
        p_mat_entry = applied_materials.get(f"part:{part.part_id}")
        p_size = [
            round(pmax[0] - pmin[0], 3),
            round(pmax[1] - pmin[1], 3),
            round(pmax[2] - pmin[2], 3),
        ]
        parts_meta.append(
            {
                "partId": part.part_id,
                "name": part.name,
                "bbox": {
                    "min": [round(pmin[0], 3), round(pmin[1], 3), round(pmin[2], 3)],
                    "max": [round(pmax[0], 3), round(pmax[1], 3), round(pmax[2], 3)],
                    "size": p_size,
                },
                "bboxSize": p_size,
                "volumeMm3": round(vol, 2),
                "surfaceAreaMm2": round(p_area, 2),
                "centroid": [round(centroid[0], 3), round(centroid[1], 3), round(centroid[2], 3)],
                "faceIds": [f["faceId"] for f in p_faces],
                "planarFaces": p_faces,
                "materialId": p_mat_entry["materialId"] if p_mat_entry else part.material_id,
                **({"customHex": p_mat_entry["customHex"]} if p_mat_entry and p_mat_entry.get("customHex") else {}),
            }
        )

    compound = _compound_from_parts(parts)
    bmin, bmax = _bbox_of_shape(compound)
    size = (
        round(bmax[0] - bmin[0], 3),
        round(bmax[1] - bmin[1], 3),
        round(bmax[2] - bmin[2], 3),
    )
    center = (
        round((bmin[0] + bmax[0]) / 2.0, 3),
        round((bmin[1] + bmax[1]) / 2.0, 3),
        round((bmin[2] + bmax[2]) / 2.0, 3),
    )
    total_vol, total_area, _ = _volume_and_area(compound)

    export_parts_to_glb(parts, face_shapes_by_part, applied_materials, glb_path)

    dfm_issues = validate_dfm(
        bbox_size=size,
        parts=parts_meta,
        ops=ops,
        applied_materials=applied_materials,
    )

    return {
        "contractVersion": 1,
        "sourceUnits": source_units,
        "units": "mm",
        "warnings": (
            ["STEP source units could not be identified. Confirm model dimensions before use."]
            if source_units == "unknown"
            else ["STEP declares multiple source length units. Confirm model dimensions before use."]
            if source_units == "mixed"
            else []
        ),
        "bbox": {
            "min": [round(bmin[0], 3), round(bmin[1], 3), round(bmin[2], 3)],
            "max": [round(bmax[0], 3), round(bmax[1], 3), round(bmax[2], 3)],
            "size": list(size),
            "center": list(center),
        },
        "volumeMm3": round(total_vol, 2),
        "surfaceAreaMm2": round(total_area, 2),
        "solidCount": len(parts),
        "planarFaceCount": len(planar_faces_all),
        "parts": parts_meta,
        "planarFaces": planar_faces_all,
        "appliedMaterials": applied_materials,
        "faceMaterialOverrides": {
            k.removeprefix("face:"): v
            for k, v in applied_materials.items()
            if k.startswith("face:")
        },
        "uvDecals": uv_decals or [],
        "dfmIssues": dfm_issues,
        "dfmCoverage": DFM_COVERAGE,
        "appliedOpsCount": len(ops),
    }


def ingest_step(source_step_path: Path, output_glb_path: Path) -> dict[str, Any]:
    parts, source_units = load_step_parts(source_step_path)
    applied_materials = {
        f"part:{p.part_id}": {"materialId": p.material_id, **({"customHex": p.custom_hex} if p.custom_hex else {})}
        for p in parts
    }
    metadata = build_metadata_and_glb(
        parts=parts,
        applied_materials=applied_materials,
        ops=[],
        source_units=source_units,
        glb_path=output_glb_path,
    )
    return {
        "sourceSha256": _sha256_file(source_step_path),
        "metadata": metadata,
    }


def replay_ops_and_export(
    source_step_path: Path,
    ops: list[dict[str, Any]],
    output_step_path: Path,
    output_glb_path: Path,
) -> dict[str, Any]:
    parts, source_units = load_step_parts(source_step_path)
    applied_materials: dict[str, dict[str, Any]] = {
        f"part:{p.part_id}": {"materialId": p.material_id}
        for p in parts
    }
    uv_decals: list[dict[str, Any]] = []

    for op in ops:
        op_type = op.get("type")
        if op_type == "scale":
            parts = _apply_scale_op(parts, op)
        elif op_type == "material_swap":
            if op.get("faceId"):
                target_kind = "face"
                target_id = op["faceId"]
            elif op.get("targetId"):
                target_kind = op.get("targetKind", "part")
                target_id = op["targetId"]
            elif op.get("partId"):
                target_kind = "part"
                target_id = op["partId"]
            else:
                raise ValueError("material_swap op requires partId, faceId, or targetId")
            key = f"{target_kind}:{target_id}"
            entry: dict[str, Any] = {"materialId": op["materialId"]}
            if op.get("customHex"):
                entry["customHex"] = op["customHex"]
            applied_materials[key] = entry
        elif op_type == "cutout":
            parts = _apply_cutout_op(parts, op)
        elif op_type == "artwork":
            parts = _apply_artwork_op(parts, op, uv_decals)
            if op.get("mode") == "mounted_layer":
                last = parts[-1]
                applied_materials[f"part:{last.part_id}"] = {"materialId": last.material_id}
        else:
            raise ValueError(f"Unknown CAD op type: {op_type}")

    export_parts_to_step(parts, applied_materials, output_step_path)
    metadata = build_metadata_and_glb(
        parts=parts,
        applied_materials=applied_materials,
        ops=ops,
        source_units=source_units,
        glb_path=output_glb_path,
        uv_decals=uv_decals,
    )
    return {
        "sourceSha256": _sha256_file(source_step_path),
        "metadata": metadata,
    }
