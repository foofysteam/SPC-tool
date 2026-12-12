"""Deterministic DFM & SpaceCrafter shop-floor constraints validator."""

from __future__ import annotations

from typing import Any

from .materials import MATERIALS, SHOP_CONSTRAINTS


DFM_COVERAGE = {
    "rulesVersion": "cad-placeholder-v1",
    "notChecked": [
        "channel_bender_geometry",
        "weld_clearance",
        "paint_assembly_order",
        "actual_led_cavity_depth",
        "actual_cutout_edge_clearance",
    ],
}


def validate_dfm(
    bbox_size: tuple[float, float, float],
    parts: list[dict[str, Any]],
    ops: list[dict[str, Any]],
    applied_materials: dict[str, dict[str, Any]],
) -> list[dict[str, Any]]:
    issues: list[dict[str, Any]] = [{
        "severity": "info",
        "code": "dfm_not_checked",
        "process": "Shop Review",
        "message": (
            "Advisory placeholder rules only. Channel-bender geometry, weld clearance, paint assembly "
            "order, actual LED cavity depth, and cutout boundary clearance were not checked."
        ),
    }]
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
                        f"Part '{part['name']}' smallest bounding-box dimension ({min_thick:.2f} mm) is below "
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
                    "Painted/powder-coated metal and acrylic/LED components detected. "
                    "Verify oven cure is complete before acrylic & LED assembly."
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
                    f"Smallest overall span ({min_span:.1f} mm) is below the "
                    f"{SHOP_CONSTRAINTS['led_min_cavity_depth_mm']:.0f} mm LED diffusion guideline [PLACEHOLDER]. "
                    "Actual cavity depth was not measured."
                ),
                "fixHint": "Deepen return depth or switch to high-density edge-lit diffuser optics.",
            }
        )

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
            if shape == "rect" or (
                shape == "rounded_rect"
                and op.get("cornerRadiusMm", 3.0) < SHOP_CONSTRAINTS["cnc_min_internal_corner_radius_mm"]
            ):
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
                diam = float(op.get("diameterMm", 10.0 if shape == "circle" else 6.0))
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
            elif op.get("source", op.get("sourceType", "text")) == "text" and float(op.get("fontSizeMm", 40.0)) < SHOP_CONSTRAINTS["channel_bender_min_letter_height_mm"]:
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
