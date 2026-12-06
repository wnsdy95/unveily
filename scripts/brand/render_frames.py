# blender -b -P render_frames.py -- <glb> <motion> <frames> <px> <outdir> [yaw_offset_deg]
import bpy, sys, math, mathutils, os
argv = sys.argv[sys.argv.index("--") + 1:]
glb, motion, frames, px, outdir = argv[0], argv[1], int(argv[2]), int(argv[3]), argv[4]
yaw_offset = math.radians(float(argv[5])) if len(argv) > 5 else 0.0
os.makedirs(outdir, exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=glb)
bpy.context.view_layer.update()
meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
mins = mathutils.Vector((1e9, 1e9, 1e9)); maxs = -mins
for o in meshes:
    for c in o.bound_box:
        w = o.matrix_world @ mathutils.Vector(c)
        mins = mathutils.Vector(map(min, mins, w)); maxs = mathutils.Vector(map(max, maxs, w))
center = (mins + maxs) / 2; size = max(maxs - mins)
pivot = mathutils.Vector((center.x, center.y, mins.z))
rig = bpy.data.objects.new("rig", None); bpy.context.scene.collection.objects.link(rig); rig.location = pivot
bpy.context.view_layer.update()
for o in bpy.context.scene.objects:
    if o.parent is None and o is not rig and o.type in {"MESH", "EMPTY"}:
        mw = o.matrix_world.copy(); o.parent = rig; o.matrix_world = mw
bpy.context.view_layer.update()
scene = bpy.context.scene
engines = bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items.keys()
scene.render.engine = "BLENDER_EEVEE_NEXT" if "BLENDER_EEVEE_NEXT" in engines else "BLENDER_EEVEE"
scene.render.film_transparent = True
scene.render.resolution_x = scene.render.resolution_y = px
scene.render.image_settings.file_format = "PNG"; scene.render.image_settings.color_mode = "RGBA"
cam_data = bpy.data.cameras.new("cam"); cam_data.type = "ORTHO"; cam_data.ortho_scale = size * 1.22
cam = bpy.data.objects.new("cam", cam_data); scene.collection.objects.link(cam); scene.camera = cam
cam.location = center + mathutils.Vector((size * 3, 0, size * 0.3)); cam.rotation_euler = (math.radians(85), 0, math.radians(90))
key = bpy.data.lights.new("key", "AREA"); key.energy = 320; key.size = size * 2.5
k = bpy.data.objects.new("key", key); scene.collection.objects.link(k)
k.location = center + mathutils.Vector((size * 2.2, -size * 1.2, size * 2)); k.rotation_euler = (math.radians(48), 0, math.radians(62))
fill = bpy.data.lights.new("fill", "AREA"); fill.energy = 110; fill.size = size * 3
f = bpy.data.objects.new("fill", fill); scene.collection.objects.link(f)
f.location = center + mathutils.Vector((size * 2, size * 1.6, size * 0.6)); f.rotation_euler = (math.radians(80), 0, math.radians(125))
world = bpy.data.worlds.new("w"); scene.world = world; world.use_nodes = True
bg = world.node_tree.nodes["Background"]; bg.inputs[0].default_value = (0.93, 0.92, 1.0, 1); bg.inputs[1].default_value = 0.55
def pose(t):
    # t in [0, 1]; returns (yaw, roll, dz, dy) in radians/units
    s = math.sin(2 * math.pi * t)
    if motion == "look":   return (math.radians(24) * math.sin(2 * math.pi * t), 0, 0, 0)
    if motion == "bob":    return (0, 0, size * 0.035 * abs(math.sin(2 * math.pi * t)), 0)
    if motion == "tilt":   return (0, math.radians(13) * math.sin(math.pi * t), 0, 0)
    if motion == "shake":
        decay = 1 - t
        return (0, math.radians(7) * math.sin(6 * math.pi * t) * decay, 0, size * 0.03 * math.sin(10 * math.pi * t) * decay)
    return (0, 0, 0, 0)
for i in range(frames):
    t = i / max(frames - 1, 1) if motion != "look" else i / frames
    yaw, roll, dz, dy = pose(t)
    rig.rotation_euler = (roll, 0, yaw + yaw_offset)
    rig.location = pivot + mathutils.Vector((0, dy, dz))
    scene.render.filepath = os.path.join(outdir, f"{i:02d}.png")
    bpy.ops.render.render(write_still=True)
print("FRAMES", frames, outdir)
