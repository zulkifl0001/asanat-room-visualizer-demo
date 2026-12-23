# A Sanat Room Visualizer Web

Separate browser workspace for the room-placement MVP. The existing floor visualizer is intentionally left untouched.

## Current prototype

- Upload or photograph a room.
- Switch between rug and wall-picture placement.
- Drag the selected product over the photograph.
- Adjust size, rotation, perspective compression, opacity, and shadow.
- Download the composite as PNG.

The current renderer is a manual interaction prototype. Automatic floor/wall detection, object occlusion, lighting transfer, and production A Sanat assets come next.

## Run

Serve this directory with any static HTTP server and open `index.html`.

From the repository root:

```powershell
python -m http.server 8080 --directory asanat-room-visualizer-web
```

Then visit `http://localhost:8080`.

