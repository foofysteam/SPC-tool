"""SpaceCrafter Shop-Floor Knowledge Base materials & machine constraints (v1 placeholder defaults)."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any


@dataclass(frozen=True)
class MaterialProfile:
    id: str
    name: str
    category: str  # acrylic | metal | paint | led | substrate
    base_color: str  # hex #RRGGBB
    metallic: float
    roughness: float
    transmission: float = 0.0
    ior: float = 1.45
    subsurface: float = 0.0
    clearcoat: float = 0.0
    anisotropic: float = 0.0
    emissive_color: str | None = None
    emissive_strength: float = 0.0
    thickness_options_mm: tuple[float, ...] = (3.0, 5.0, 10.0)
    max_sheet_mm: tuple[float, float] = (1220.0, 2440.0)
    outdoor_rated: bool = True
    notes: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "category": self.category,
            "baseColor": self.base_color,
            "metallic": self.metallic,
            "roughness": self.roughness,
            "transmission": self.transmission,
            "ior": self.ior,
            "subsurface": self.subsurface,
            "clearcoat": self.clearcoat,
            "anisotropic": self.anisotropic,
            "emissiveColor": self.emissive_color,
            "emissiveStrength": self.emissive_strength,
            "thicknessOptionsMm": list(self.thickness_options_mm),
            "maxSheetMm": list(self.max_sheet_mm),
            "outdoorRated": self.outdoor_rated,
            "notes": self.notes,
        }


MATERIALS: dict[str, MaterialProfile] = {
    "brushed_aluminum": MaterialProfile(
        id="brushed_aluminum",
        name="Brushed Aluminum (5052/6061)",
        category="metal",
        base_color="#c8ced6",
        metallic=0.92,
        roughness=0.28,
        anisotropic=0.65,
        thickness_options_mm=(1.5, 2.0, 3.0, 5.0, 6.0),
        max_sheet_mm=(1220.0, 2440.0),
        outdoor_rated=True,
        notes="[PLACEHOLDER] CNC/Fiber-laser cuttable; TIG weldable >= 1.5 mm.",
    ),
    "powder_coat_black": MaterialProfile(
        id="powder_coat_black",
        name="Powder Coat Matte Black (RAL 9005)",
        category="paint",
        base_color="#1c1f26",
        metallic=0.08,
        roughness=0.45,
        clearcoat=0.15,
        thickness_options_mm=(1.5, 2.0, 3.0),
        max_sheet_mm=(1800.0, 3000.0),
        outdoor_rated=True,
        notes="[PLACEHOLDER] Oven-cured finish; must precede acrylic/LED mounting.",
    ),
    "powder_coat_white": MaterialProfile(
        id="powder_coat_white",
        name="Powder Coat Satin White (RAL 9016)",
        category="paint",
        base_color="#eef0f3",
        metallic=0.04,
        roughness=0.32,
        clearcoat=0.25,
        thickness_options_mm=(1.5, 2.0, 3.0),
        max_sheet_mm=(1800.0, 3000.0),
        outdoor_rated=True,
        notes="[PLACEHOLDER] Oven-cured finish; must precede acrylic/LED mounting.",
    ),
    "frosted_opal_acrylic": MaterialProfile(
        id="frosted_opal_acrylic",
        name="Frosted Opal Cast Acrylic",
        category="acrylic",
        base_color="#f4f7fb",
        metallic=0.0,
        roughness=0.38,
        transmission=0.68,
        ior=1.49,
        subsurface=0.45,
        thickness_options_mm=(3.0, 5.0, 8.0, 10.0, 15.0, 20.0),
        max_sheet_mm=(1220.0, 2440.0),
        outdoor_rated=True,
        notes="[PLACEHOLDER] CO2 laser / CNC router; ideal for backlit push-through faces.",
    ),
    "clear_cast_acrylic": MaterialProfile(
        id="clear_cast_acrylic",
        name="Clear Cast Acrylic",
        category="acrylic",
        base_color="#e6f2ff",
        metallic=0.0,
        roughness=0.06,
        transmission=0.92,
        ior=1.49,
        thickness_options_mm=(3.0, 5.0, 8.0, 10.0, 15.0, 20.0),
        max_sheet_mm=(1220.0, 2440.0),
        outdoor_rated=True,
        notes="[PLACEHOLDER] Optical clarity; flame/diamond polish edges.",
    ),
    "brushed_ss_304": MaterialProfile(
        id="brushed_ss_304",
        name="Brushed Stainless Steel 304",
        category="metal",
        base_color="#b7bcc4",
        metallic=0.95,
        roughness=0.24,
        anisotropic=0.7,
        thickness_options_mm=(1.2, 1.5, 2.0, 3.0),
        max_sheet_mm=(1220.0, 2440.0),
        outdoor_rated=True,
        notes="[PLACEHOLDER] Fiber laser up to 6 mm; requires etch primer if painted.",
    ),
    "satin_brass": MaterialProfile(
        id="satin_brass",
        name="Satin Brushed Brass",
        category="metal",
        base_color="#c8a258",
        metallic=0.94,
        roughness=0.26,
        anisotropic=0.55,
        thickness_options_mm=(1.5, 2.0, 3.0, 5.0),
        max_sheet_mm=(1220.0, 2440.0),
        outdoor_rated=True,
        notes="[PLACEHOLDER] Clear lacquer seal recommended for outdoor installations.",
    ),
    "led_warm_3000k": MaterialProfile(
        id="led_warm_3000k",
        name="Warm White LED Module (3000K)",
        category="led",
        base_color="#ffe2b5",
        metallic=0.0,
        roughness=0.2,
        emissive_color="#ffbc66",
        emissive_strength=14.0,
        thickness_options_mm=(6.0, 10.0),
        max_sheet_mm=(1220.0, 2440.0),
        outdoor_rated=True,
        notes="[PLACEHOLDER] Requires >= 45 mm cavity depth for hotspot-free halo diffusion.",
    ),
    "led_cool_6000k": MaterialProfile(
        id="led_cool_6000k",
        name="Cool White LED Module (6000K)",
        category="led",
        base_color="#eaf3ff",
        metallic=0.0,
        roughness=0.2,
        emissive_color="#d6eaff",
        emissive_strength=16.0,
        thickness_options_mm=(6.0, 10.0),
        max_sheet_mm=(1220.0, 2440.0),
        outdoor_rated=True,
        notes="[PLACEHOLDER] High-output IP65 architectural signage module.",
    ),
    "paint_pu_custom": MaterialProfile(
        id="paint_pu_custom",
        name="Automotive PU Spray Paint",
        category="paint",
        base_color="#3568d4",
        metallic=0.22,
        roughness=0.18,
        clearcoat=0.85,
        thickness_options_mm=(1.5, 2.0, 3.0, 5.0),
        max_sheet_mm=(1800.0, 3000.0),
        outdoor_rated=True,
        notes="[PLACEHOLDER] RAL/Pantone custom match; spray booth max 3000x1800x1500 mm.",
    ),
}


DEFAULT_MATERIAL_ID = "brushed_aluminum"

# Industry placeholder machine constraints per Section 5 of spatial-branding-studio.plan.md
SHOP_CONSTRAINTS: dict[str, Any] = {
    "cnc_bed_mm": (1300.0, 2500.0),
    "cnc_min_internal_corner_radius_mm": 1.5,
    "laser_bed_mm": (1300.0, 2500.0),
    "paint_booth_mm": (3000.0, 1800.0, 1500.0),
    "aluminum_tig_min_thickness_mm": 1.5,
    "channel_bender_min_radius_mm": 6.0,
    "channel_bender_min_letter_height_mm": 120.0,
    "led_min_cavity_depth_mm": 45.0,
    "structural_subframe_span_mm": 1800.0,
    "min_cutout_edge_margin_mm": 3.0,
    "min_hole_diameter_mm": 2.0,
}


def hex_to_rgba_float(hex_color: str, alpha: float = 1.0) -> tuple[float, float, float, float]:
    h = hex_color.lstrip("#")
    if len(h) != 6:
        return (0.78, 0.80, 0.84, alpha)
    r = int(h[0:2], 16) / 255.0
    g = int(h[2:4], 16) / 255.0
    b = int(h[4:6], 16) / 255.0
    return (r, g, b, alpha)


def hex_to_rgba_u8(hex_color: str, alpha: int = 255) -> tuple[int, int, int, int]:
    r, g, b, _ = hex_to_rgba_float(hex_color)
    return (int(round(r * 255)), int(round(g * 255)), int(round(b * 255)), alpha)


def get_material(material_id: str | None) -> MaterialProfile:
    if material_id and material_id in MATERIALS:
        return MATERIALS[material_id]
    return MATERIALS[DEFAULT_MATERIAL_ID]


def list_materials() -> list[dict[str, Any]]:
    return [m.to_dict() for m in MATERIALS.values()]
