"""Headless Blender Cycles studio render script.

Invoked via:
  blender -b --factory-startup --python blender_cycles.py -- --config /path/to/render_config.json
"""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path
from typing import Any


def _parse_args() -> dict[str, Any]:
    argv = sys.argv
    if "--" not in argv:
        raise SystemExit("Expected '-- --config <path>' arguments")
    args = argv[argv.index("--") + 1 :]
    if "--config" not in args:
        raise SystemExit("Missing --config argument")
    cfg_path = Path(args[args.index("--config") + 1])
    return json.loads(cfg_path.read_text(encoding="utf-8"))


def _hex_to_linear_rgba(hex_color: str, alpha: float = 1.0) -> tuple[float, float, float, float]:
    h = hex_color.lstrip("#")
    if len(h) != 6:
        return (0.7, 0.72, 0.75, alpha)

    def srgb_to_lin(c: float) -> float:
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

    r = srgb_to_lin(int(h[0:2], 16) / 255.0)
    g = srgb_to_lin(int(h[2:4], 16) / 255.0)
    b = srgb_to_lin(int(h[4:6], 16) / 255.0)
    return (r, g, b, alpha)


def _build_cycles_material(
    bpy: Any,
    name: str,
    mat_spec: dict[str, Any],
    custom_hex: str | None = None,
) -> Any:
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (450, 0)

    emissive_hex = mat_spec.get("emissiveColor")
    emissive_strength = float(mat_spec.get("emissiveStrength") or 0.0)

    if emissive_hex and emissive_strength > 0:
        emis = nt.nodes.new("ShaderNodeEmission")
        emis.inputs["Color"].default_value = _hex_to_linear_rgba(custom_hex or emissive_hex)
        emis.inputs["Strength"].default_value = emissive_strength
        nt.links.new(emis.outputs["Emission"], out.inputs["Surface"])
        return mat

    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (100, 0)
    base_rgba = _hex_to_linear_rgba(custom_hex or mat_spec.get("baseColor", "#c8ced6"))
    bsdf.inputs["Base Color"].default_value = base_rgba
    bsdf.inputs["Metallic"].default_value = float(mat_spec.get("metallic", 0.0))
    roughness = float(mat_spec.get("roughness", 0.35))
    bsdf.inputs["Roughness"].default_value = roughness

    transmission = float(mat_spec.get("transmission", 0.0))
    if transmission > 0 and "Transmission Weight" in bsdf.inputs:
        bsdf.inputs["Transmission Weight"].default_value = transmission
    elif transmission > 0 and "Transmission" in bsdf.inputs:
        bsdf.inputs["Transmission"].default_value = transmission

    if "IOR" in bsdf.inputs:
        bsdf.inputs["IOR"].default_value = float(mat_spec.get("ior", 1.45))

    subsurface = float(mat_spec.get("subsurface", 0.0))
    if subsurface > 0 and "Subsurface Weight" in bsdf.inputs:
        bsdf.inputs["Subsurface Weight"].default_value = subsurface

    clearcoat = float(mat_spec.get("clearcoat", 0.0))
    if clearcoat > 0 and "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = clearcoat
        bsdf.inputs["Coat Roughness"].default_value = max(0.03, roughness * 0.35)

    anisotropic = float(mat_spec.get("anisotropic", 0.0))
    if anisotropic > 0:
        if "Anisotropic" in bsdf.inputs:
            bsdf.inputs["Anisotropic"].default_value = anisotropic
        # Add subtle brushed metal micro-variation along X
        tex_coord = nt.nodes.new("ShaderNodeTexCoord")
        tex_coord.location = (-600, -100)
        mapping = nt.nodes.new("ShaderNodeMapping")
        mapping.location = (-400, -100)
        mapping.inputs["Scale"].default_value = (4.0, 140.0, 4.0)
        noise = nt.nodes.new("ShaderNodeTexNoise")
        noise.location = (-200, -100)
        noise.inputs["Scale"].default_value = 18.0
        noise.inputs["Detail"].default_value = 6.0
        ramp = nt.nodes.new("ShaderNodeMapRange")
        ramp.location = (-30, -100)
        ramp.inputs["To Min"].default_value = max(0.08, roughness - 0.08)
        ramp.inputs["To Max"].default_value = min(0.75, roughness + 0.08)
        nt.links.new(tex_coord.outputs["Object"], mapping.inputs["Vector"])
        nt.links.new(mapping.outputs["Vector"], noise.inputs["Vector"])
        nt.links.new(noise.outputs["Fac"], ramp.inputs["Value"])
        nt.links.new(ramp.outputs["Result"], bsdf.inputs["Roughness"])

    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat


def _scene_bounds(bpy: Any, mathutils: Any, objects: list[Any]) -> tuple[Any, Any, float]:
    pts = []
    for obj in objects:
        if obj.type != "MESH":
            continue
        for corner in obj.bound_box:
            pts.append(obj.matrix_world @ mathutils.Vector(corner))
    if not pts:
        return mathutils.Vector((0, 0, 0)), mathutils.Vector((0.2, 0.2, 0.2)), 0.2
    xs = [p.x for p in pts]
    ys = [p.y for p in pts]
    zs = [p.z for p in pts]
    bmin = mathutils.Vector((min(xs), min(ys), min(zs)))
    bmax = mathutils.Vector((max(xs), max(ys), max(zs)))
    diag = (bmax - bmin).length
    return bmin, bmax, max(diag, 0.05)


def main() -> None:
    import bpy
    import mathutils

    cfg = _parse_args()
    glb_path = cfg["glbPath"]
    output_path = cfg["outputPath"]
    preset = cfg.get("preset", "hero_three_quarter")
    width = int(cfg.get("width", 1280))
    height = int(cfg.get("height", 720))
    samples = int(cfg.get("samples", 32))
    backdrop_hex = cfg.get("backdropColor", "#14171e")
    applied_materials: dict[str, dict[str, Any]] = cfg.get("appliedMaterials", {})
    materials_catalog: dict[str, dict[str, Any]] = cfg.get("materialsCatalog", {})

    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene

    # Studio GLBs retain OCCT metres in X-right, Y-depth, Z-up coordinates.
    # Blender automatically converts glTF's conventional Y-up to Z-up during
    # import. Undo that conversion ONCE per root (often an empty assembly node),
    # preserving child transforms and the orientation used by the HLR drawings.
    bpy.ops.import_scene.gltf(filepath=glb_path)
    imported_meshes = [o for o in scene.objects if o.type == "MESH"]
    if not imported_meshes:
        raise ValueError("Studio GLB has no renderable geometry")
    roots = [obj for obj in scene.objects if obj.parent is None]
    restore_cad_axes = mathutils.Matrix.Rotation(-math.pi / 2, 4, "X")
    for root in roots:
        root.matrix_world = restore_cad_axes @ root.matrix_world
    bpy.context.view_layer.update()

    # Map node names (part_0__part_0_face_0) to calibrated Cycles shaders
    built_mats: dict[tuple[str, str | None], Any] = {}
    for obj in imported_meshes:
        node_name = obj.name
        part_id = node_name.split("__")[0] if "__" in node_name else node_name
        face_id = node_name.split("__")[1] if "__" in node_name else ""
        entry = applied_materials.get(f"face:{face_id}") or applied_materials.get(f"part:{part_id}")
        mat_id = (entry or {}).get("materialId", "brushed_aluminum")
        custom_hex = (entry or {}).get("customHex")
        key = (mat_id, custom_hex)
        if key not in built_mats:
            mat_spec = materials_catalog.get(mat_id, {"baseColor": "#c8ced6", "metallic": 0.9, "roughness": 0.3})
            built_mats[key] = _build_cycles_material(bpy, f"SPC_{mat_id}", mat_spec, custom_hex)
        obj.data.materials.clear()
        obj.data.materials.append(built_mats[key])

    # Center model in X/Y and sit bottom at Z=0
    bmin, bmax, diag = _scene_bounds(bpy, mathutils, imported_meshes)
    center_xy = mathutils.Vector(((bmin.x + bmax.x) / 2.0, (bmin.y + bmax.y) / 2.0, bmin.z))
    for root in roots:
        root.location -= center_xy
    bpy.context.view_layer.update()
    bmin, bmax, diag = _scene_bounds(bpy, mathutils, imported_meshes)
    target = (bmin + bmax) / 2.0

    # Configure Cycles
    scene.render.engine = "CYCLES"
    scene.cycles.samples = samples
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.max_bounces = 6
    scene.cycles.diffuse_bounces = 3
    scene.cycles.glossy_bounces = 3
    scene.cycles.transmission_bounces = 6

    # Prefer GPU (OPTIX/CUDA) when present, otherwise CPU without failing on missing OIDN
    configured_gpu = False
    try:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        for compute_type in ("OPTIX", "CUDA"):
            prefs.compute_device_type = compute_type
            prefs.get_devices()
            gpu_devices = [d for d in prefs.devices if d.type in ("OPTIX", "CUDA")]
            if gpu_devices:
                for d in gpu_devices:
                    d.use = True
                scene.cycles.device = "GPU"
                configured_gpu = True
                break
    except Exception:
        configured_gpu = False

    if not configured_gpu:
        scene.cycles.device = "CPU"
        scene.cycles.use_denoising = False

    scene.render.resolution_x = width
    scene.render.resolution_y = height
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.filepath = output_path

    # Studio World & Color Management
    world = bpy.data.worlds.new("StudioWorld")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = _hex_to_linear_rgba(backdrop_hex)
        bg.inputs["Strength"].default_value = 0.25 if preset == "wall_backdrop" else 0.45

    try:
        scene.view_settings.view_transform = "AgX"
    except Exception:
        scene.view_settings.view_transform = "Filmic"

    # Backdrop geometry per preset
    if preset == "transparent_png":
        scene.render.film_transparent = True
    elif preset == "wall_backdrop":
        # Architectural concrete/plaster backdrop behind +Y and floor under Z=0
        bpy.ops.mesh.primitive_plane_add(size=diag * 8.0, location=(0.0, bmax.y + diag * 0.06, target.z))
        wall = bpy.context.active_object
        wall.rotation_euler = (math.radians(90.0), 0.0, 0.0)
        wall_mat = _build_cycles_material(
            bpy,
            "StudioWall",
            {"baseColor": "#2b303a", "metallic": 0.0, "roughness": 0.85},
        )
        wall.data.materials.append(wall_mat)

        bpy.ops.mesh.primitive_plane_add(size=diag * 8.0, location=(0.0, 0.0, 0.0))
        floor = bpy.context.active_object
        floor.data.materials.append(wall_mat)
    else:
        # Studio cyclorama floor
        bpy.ops.mesh.primitive_plane_add(size=diag * 10.0, location=(0.0, 0.0, -0.0005))
        floor = bpy.context.active_object
        floor_mat = _build_cycles_material(
            bpy,
            "StudioFloor",
            {"baseColor": "#171b23", "metallic": 0.0, "roughness": 0.55},
        )
        floor.data.materials.append(floor_mat)

    # 3-Point Studio Lighting
    def add_area_light(name: str, loc: tuple[float, float, float], energy: float, size: float, color: tuple[float, float, float] = (1.0, 1.0, 1.0)) -> None:
        ldata = bpy.data.lights.new(name=name, type="AREA")
        ldata.energy = energy
        ldata.size = size
        ldata.color = color
        lobj = bpy.data.objects.new(name, ldata)
        bpy.context.collection.objects.link(lobj)
        lobj.location = loc
        direction = target - mathutils.Vector(loc)
        lobj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()

    d = max(diag, 0.1)
    energy_scale = (d ** 2) * 180.0
    add_area_light("KeyLight", (d * 1.3, -d * 1.6, d * 1.4), energy_scale * 1.4, d * 0.9, (1.0, 0.98, 0.95))
    add_area_light("FillLight", (-d * 1.6, -d * 1.1, d * 0.8), energy_scale * 0.65, d * 1.2, (0.88, 0.93, 1.0))
    add_area_light("RimLight", (0.0, d * 1.4, d * 1.5), energy_scale * 0.9, d * 0.8, (0.95, 0.98, 1.0))

    # Camera setup per preset
    cam_data = bpy.data.cameras.new("StudioCam")
    cam_obj = bpy.data.objects.new("StudioCam", cam_data)
    bpy.context.collection.objects.link(cam_obj)
    scene.camera = cam_obj

    if preset == "front_ortho":
        cam_data.type = "ORTHO"
        cam_data.sensor_fit = "HORIZONTAL"
        cam_data.ortho_scale = max(bmax.x - bmin.x, (bmax.z - bmin.z) * width / height) * 1.35
        cam_pos = target + mathutils.Vector((0, -d * 2.5, 0))
    elif preset == "detail_closeup":
        cam_data.lens = 85.0
        cam_pos = mathutils.Vector((target.x + d * 0.65, target.y - d * 0.85, target.z + d * 0.38))
    elif preset == "wall_backdrop":
        cam_data.lens = 50.0
        cam_pos = mathutils.Vector((target.x + d * 0.45, target.y - d * 1.65, target.z + d * 0.25))
    else:
        # hero_three_quarter & transparent_png
        cam_data.lens = 50.0
        cam_pos = mathutils.Vector((target.x + d * 1.15, target.y - d * 1.35, target.z + d * 0.65))

    rotation = (target - cam_pos).to_track_quat("-Z", "Y")
    if preset in ("hero_three_quarter", "transparent_png", "wall_backdrop"):
        # Fit the full projected volume, including the nearer corners, without
        # changing camera direction. Detail close-ups are intentionally cropped.
        cam_data.sensor_fit = "HORIZONTAL"
        tan_x = cam_data.sensor_width / (2 * cam_data.lens)
        tan_y = tan_x * height / width
        distance = (cam_pos - target).length
        inverse = rotation.inverted()
        for x in (bmin.x, bmax.x):
            for y in (bmin.y, bmax.y):
                for z in (bmin.z, bmax.z):
                    corner = inverse @ (mathutils.Vector((x, y, z)) - target)
                    distance = max(distance, corner.z + 1.12 * max(abs(corner.x) / tan_x, abs(corner.y) / tan_y))
        cam_pos = target + (cam_pos - target).normalized() * distance
    cam_obj.location = cam_pos
    cam_obj.rotation_euler = rotation.to_euler()
    cam_data.clip_end = max(cam_data.clip_end, (cam_pos - target).length + 10 * d)

    bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    main()
