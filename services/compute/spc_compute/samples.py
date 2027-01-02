"""Deterministic sample STEP files for tests and desktop quick-load."""

from __future__ import annotations

from pathlib import Path

import cadquery as cq

from .cad_engine import PartRecord, export_parts_to_step


SAMPLE_CATALOG: list[dict[str, str]] = [
    {
        "id": "channel_sign_plate",
        "name": "Channel Sign Backplate (600x220x12 mm)",
        "description": "Brushed aluminum sign fascia plate with mounting holes and raised border.",
    },
    {
        "id": "layered_lightbox",
        "name": "Halo Lightbox Assembly (500x240x65 mm)",
        "description": "Two-part sign assembly: painted aluminum housing + frosted opal acrylic diffuser face.",
    },
    {
        "id": "mounting_bracket",
        "name": "L-Angle Wall Bracket (160x120x80 mm)",
        "description": "Architectural standoff mounting bracket with corner ribs and countersunk plate.",
    },
    {
        "id": "blank_plate",
        "name": "Blank Plate (400x280x8 mm)",
        "description": "Simple rectangular starting solid for a from-scratch or non-sign design. No sign holes or border.",
    },
    {
        "id": "blank_box",
        "name": "Blank Box (300x200x80 mm)",
        "description": "Simple rectangular box starting solid for a dimensional from-scratch or non-sign design.",
    },
]


def generate_sample_step(sample_id: str, output_path: Path) -> Path:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    if sample_id == "channel_sign_plate":
        plate = (
            cq.Workplane("XZ")
            .box(600, 220, 12)
            .edges("|Y")
            .fillet(8)
        )
        parts = [
            PartRecord(
                part_id="part_0",
                name="SignBackplate",
                shape=plate.val().wrapped,
                material_id="brushed_aluminum",
            )
        ]
        export_parts_to_step(parts, {"part:part_0": {"materialId": "brushed_aluminum"}}, output_path)
        return output_path

    if sample_id == "layered_lightbox":
        # Housing cabinet: 500 wide (X) x 55 deep (Y) x 240 tall (Z)
        housing = (
            cq.Workplane("XZ")
            .box(500, 240, 55)
            .edges("|Y")
            .fillet(10)
        )
        # Acrylic push-through face: sitting in front (-Y side)
        acrylic_face = (
            cq.Workplane("XZ", origin=(0, -32.5, 0))
            .box(460, 200, 10)
            .edges("|Y")
            .fillet(6)
        )
        parts = [
            PartRecord(
                part_id="part_0",
                name="LightboxCabinet",
                shape=housing.val().wrapped,
                material_id="powder_coat_black",
            ),
            PartRecord(
                part_id="part_1",
                name="AcrylicDiffuserFace",
                shape=acrylic_face.val().wrapped,
                material_id="frosted_opal_acrylic",
            ),
        ]
        export_parts_to_step(
            parts,
            {
                "part:part_0": {"materialId": "powder_coat_black"},
                "part:part_1": {"materialId": "frosted_opal_acrylic"},
            },
            output_path,
        )
        return output_path

    if sample_id == "mounting_bracket":
        # Base plate (XY) + vertical flange (XZ)
        base = cq.Workplane("XY").box(160, 120, 8)
        flange = cq.Workplane("XY", origin=(0, 56, 44)).box(160, 8, 80)
        bracket = base.union(flange)
        parts = [
            PartRecord(
                part_id="part_0",
                name="WallBracket",
                shape=bracket.val().wrapped,
                material_id="brushed_ss_304",
            )
        ]
        export_parts_to_step(parts, {"part:part_0": {"materialId": "brushed_ss_304"}}, output_path)
        return output_path

    if sample_id == "blank_plate":
        plate = cq.Workplane("XZ").box(400, 280, 8)
        parts = [
            PartRecord(
                part_id="part_0",
                name="StartingPlate",
                shape=plate.val().wrapped,
                material_id="brushed_aluminum",
            )
        ]
        export_parts_to_step(parts, {"part:part_0": {"materialId": "brushed_aluminum"}}, output_path)
        return output_path

    if sample_id == "blank_box":
        box = cq.Workplane("XZ").box(300, 200, 80)
        parts = [
            PartRecord(
                part_id="part_0",
                name="StartingBox",
                shape=box.val().wrapped,
                material_id="powder_coat_black",
            )
        ]
        export_parts_to_step(parts, {"part:part_0": {"materialId": "powder_coat_black"}}, output_path)
        return output_path

    raise ValueError(f"Unknown sample STEP id: {sample_id}")
