"""Deterministic DFM & SpaceCrafter shop-floor constraints validator."""

from __future__ import annotations

from typing import Any

from .materials import MATERIALS, SHOP_CONSTRAINTS


def validate_dfm(
    bbox_size: tuple[float, float, float],
    parts: list[dict[str, Any]],
    planar_faces: list[dict[str, Any]],
    ops: list[dict[str, Any]],
    applied_materials: dict[str, dict[str, Any]],
) -> list[dict[str, Any]]:
    issues: list[dict[str, Any]] = []
    dx, dy, dz = bbox_size
    dims_sorted = sorted([dx, dy, dz], reverse=True)
    max_span, mid_span, min_span = dims_sorted[0], dims_sorted[1], dims_sorted[2]

    cnc_w, cnc_l = sorted(SHOP_CONSTRAINTS["cnc_bed_mm"])
    if max_span > cnc_l or mid_span > cnc_w:
        issues.append(
            {
                "severity": "warning",
                "code": "cnc_bed_envelope",
                "process": "CNC / Laser Bed",
                "message": (
                    f"Assembly footprint ({max_span:.1f} × {mid_span:.1f} mm) exceeds "
                    f"single-sheet CNC/laser bed ({cnc_w:.0f} × {cnc_l:.0f} mm [PLACEHOLDER])."
                ),
                "fixHint": "Add a multi-panel seam split or scale down below 1300 × 2500 mm.",
            }
        )

    booth_dims = sorted(SHOP_CONSTRAINTS["paint_booth_mm"], reverse=True)
    if max_span > booth_dims[0] or mid_span > booth_dims[1] or min_span > booth_dims[2]:
        issues.append(
            {
                "severity": "error",
                "code": "paint_booth_envelope",
                "process": "Paint Shop",
                "message": (
                    f"Dimensions ({dx:.1f} × {dy:.1f} × {dz:.1f} mm) exceed curing oven / "
                    f"paint booth envelope (3000 × 1800 × 1500 mm [PLACEHOLDER])."
                ),
                "fixHint": "Split oversized housing into bolted sub-assemblies before finishing.",
            }
        )

    if max_span > SHOP_CONSTRAINTS["structural_subframe_span_mm"]:
        issues.append(
            {
                "severity": "info",
                "code": "structural_subframe_required",
                "process": "Welding / Structural",
                "message": (
                    f"Span {max_span:.1f} mm exceeds {SHOP_CONSTRAINTS['structural_subframe_span_mm']:.0f} mm "
                    "threshold; internal welded sub-frame recommended."
                ),
                "fixHint": "Include aluminum or MS square-tube sub-frame in fabrication pack.",
            }
        )

    # Check material-specific part thickness & assembly-order constraints
    used_categories: set[str] = set()
    for part in parts:
        mat_id = part.get("materialId", "brushed_aluminum")
        if f"part:{part['partId']}" in applied_materials:
            mat_id = applied_materials[f"part:{part['partId']}"]["materialId"]
        mat = MATERIALS.get(mat_id)
        if mat:
            used_categories.add(mat.category)
        p_dims = sorted(part.get("bboxSize", [0.0, 0.0, 0.0]))
        min_thick = p_dims[0] if p_dims else 0.0
        if (
            mat
            and mat.category == "metal"
            and 0.0 < min_thick < SHOP_CONSTRAINTS["aluminum_tig_min_thickness_mm"]
        ):
            issues.append(
                {
                    "severity": "warning",
                    "code": "tig_weld_min_thickness",
                    "process": "Aluminum / Hand Welding",
                    "message": (
                        f"Part '{part['name']}' minimum thickness ({min_thick:.2f} mm) is below "
                        f"TIG weld threshold ({SHOP_CONSTRAINTS['aluminum_tig_min_thickness_mm']:.1f} mm [PLACEHOLDER])."
                    ),
                    "fixHint": "Increase sheet gauge to >= 1.5 mm or use mechanical standoffs/rivets.",
                }
            )

    for mat_entry in applied_materials.values():
        mat = MATERIALS.get(mat_entry.get("materialId", ""))
        if mat:
            used_categories.add(mat.category)

    if "paint" in used_categories and ("acrylic" in used_categories or "led" in used_categories):
        issues.append(
            {
                "severity": "info",
                "code": "paint_before_acrylic_order",
                "process": "Paint Shop / Assembly Order",
                "message": (
                    "Painted/powder-coated metal and acrylic/LED components detected: "
                    "oven cure must complete strictly before acrylic & LED assembly."
                ),
                "fixHint": "Specify post-cure mechanical/VHB mounting in fabrication sheet notes.",
            }
        )

    if "led" in used_categories and min_span < SHOP_CONSTRAINTS["led_min_cavity_depth_mm"]:
        issues.append(
            {
                "severity": "warning",
                "code": "led_cavity_depth",
                "process": "General Fabrication / LED",
                "message": (
                    f"Overall depth ({min_span:.1f} mm) is shallower than "
                    f"{SHOP_CONSTRAINTS['led_min_cavity_depth_mm']:.0f} mm LED diffusion depth [PLACEHOLDER]."
                ),
                "fixHint": "Deepen return depth or switch to high-density edge-lit diffuser optics.",
            }
        )

    face_map = {f["faceId"]: f for f in planar_faces}

    for op in ops:
        op_id = op.get("id")
        op_type = op.get("type")
        if op_type == "scale" and op.get("mode") == "dimensions" and not op.get("lockAspect", True):
            t = op.get("targetDimensionsMm") or {}
            ratios = []
            if t.get("x") and dx:
                ratios.append(float(t["x"]))
            if t.get("y") and dy:
                ratios.append(float(t["y"]))
            if t.get("z") and dz:
                ratios.append(float(t["z"]))
            if len(ratios) >= 2:
                issues.append(
                    {
                        "severity": "warning",
                        "code": "non_uniform_scale",
                        "process": "CAD Geometry",
                        "message": "Non-uniform scaling can elongate circular mounting holes and alter sheet gauge.",
                        "fixHint": "Prefer uniform scaling + explicit cutouts for standard fastener diameters.",
                        "opId": op_id,
                    }
                )
        elif op_type == "cutout":
            shape = op.get("shape")
            if shape == "rect" and (op.get("cornerRadiusMm") or 0.0) < SHOP_CONSTRAINTS["cnc_min_internal_corner_radius_mm"]:
                issues.append(
                    {
                        "severity": "warning",
                        "code": "cnc_internal_corner_radius",
                        "process": "CNC Router",
                        "message": (
                            "Sharp rectangular cutout lacks >= 1.5 mm internal corner radius "
                            "for standard 3 mm CNC endmill [PLACEHOLDER]."
                        ),
                        "fixHint": "Switch to 'rounded_rect' with cornerRadiusMm >= 1.5 mm or laser-cut.",
                        "opId": op_id,
                    }
                )
            if shape in ("circle", "hole_pattern"):
                diam = float(op.get("diameterMm") or 0.0)
                if 0 < diam < SHOP_CONSTRAINTS["min_hole_diameter_mm"]:
                    issues.append(
                        {
                            "severity": "warning",
                            "code": "hole_too_small",
                            "process": "CNC / Drilling",
                            "message": f"Hole diameter ({diam:.1f} mm) is smaller than 2.0 mm standard drill/laser minimum.",
                            "fixHint": "Increase hole diameter to >= 3.0 mm for M3/M4 standoffs.",
                            "opId": op_id,
                        }
                    )
            face = face_map.get(op.get("faceId", ""))
            if face:
                b = face["bounds2d"]
                u = float(op.get("uMm") or 0.0)
                v = float(op.get("vMm") or 0.0)
                half_w = float(op.get("widthMm") or op.get("diameterMm") or 0.0) / 2.0
                half_h = float(op.get("heightMm") or op.get("diameterMm") or 0.0) / 2.0
                margin_u = min((u - half_w) - b["minU"], b["maxU"] - (u + half_w))
                margin_v = min((v - half_h) - b["minV"], b["maxV"] - (v + half_h))
                if min(margin_u, margin_v) < SHOP_CONSTRAINTS["min_cutout_edge_margin_mm"]:
                    issues.append(
                        {
                            "severity": "warning",
                            "code": "cutout_edge_clearance",
                            "process": "General Fabrication",
                            "message": "Cutout comes within 3.0 mm of face boundary; risk of edge tear-out.",
                            "fixHint": "Move cutout inward so wall margin is >= 3.0 mm (or >= 1.5x thickness).",
                            "opId": op_id,
                        }
                    )
        elif op_type == "artwork":
            if op.get("mode") == "uv_decal":
                issues.append(
                    {
                        "severity": "info",
                        "code": "artwork_uv_decal_visual_only",
                        "process": "CAD Export",
                        "message": "Artwork op is set to 'uv_decal' (visual/Cycles preview only; not exported as BREP solid).",
                        "fixHint": "Use 'emboss', 'deboss', or 'mounted_layer' to include geometry in STEP/DXF.",
                        "opId": op_id,
                    }
                )
            elif op.get("sourceType") == "text" and float(op.get("fontSizeMm") or 0.0) < SHOP_CONSTRAINTS["channel_bender_min_letter_height_mm"]:
                if op.get("mode") == "mounted_layer":
                    issues.append(
                        {
                            "severity": "info",
                            "code": "channel_bender_min_height",
                            "process": "Channel Bender",
                            "message": (
                                f"Text height ({op.get('fontSizeMm')} mm) is below automated channel-bender "
                                f"minimum ({SHOP_CONSTRAINTS['channel_bender_min_letter_height_mm']:.0f} mm [PLACEHOLDER])."
                            ),
                            "fixHint": "Fabricate via CNC/laser-cut flat or push-through acrylic instead of bent coil returns.",
                            "opId": op_id,
                        }
                    )

    return issues
