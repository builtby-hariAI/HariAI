# Hari idle wallpaper spec

An idle wallpaper is a calm, dim background that matches the Hari Signature look. It has no text, no logos and no faces. It must be safe to leave on a screen all day.

## Palette (from hub-pages/signature.css)
- Light: background #eef1fb, accent #4257b3, rust #b3593a.
- Dark: background #181c3c, accent #86b4e8, rust #e39a78.
- Haze blobs use the accent (mostly) and rust (one or two small ones). Nothing else.

## Layers, back to front
1. Flat background colour.
2. Haze: 4 to 7 soft radial blobs, radius 25% to 55% of the longer side, centres anywhere inside the frame. Accent blobs peak at 8% to 16% opacity, rust blobs at 4% to 8%. Edges fade fully to zero.
3. Grid: 1 px lines (scaled with size) every 26 px at 1280x720, accent at 6% opacity (same as the pages). The pitch scales with width so 4K looks the same as 720p.
4. Accent lines: 2 to 4 thin, long, gently curved lines in the accent colour at 10% to 18% opacity, plus a few small dots at 12% opacity. They never enter the centre safe area.

## Safe areas
- Edge margin: 6% of width and height. Lines and dots stay inside it.
- Centre zone: the middle 50% of the width and 40% of the height is haze and grid only, so widgets and clocks sit on a quiet area. Works the same at 1280x720 and 3840x2160 because it is proportional.

## Burn-in and contrast rules
- No pure white or pure black anywhere. Brightest pixel stays near the theme background plus a small tint.
- Total contrast between the brightest and darkest area is low: haze never exceeds 16% opacity.
- No sharp high-contrast edges, no static bright shapes. Lines are thin and dim.
- No text, logos or recognisable symbols.

## Generator parameters (generate.html)
- seed: any integer or word, default 1. Same seed, theme and size give the same image every time.
- theme: light or dark, default dark.
- w, h: pixel size, default 1280 and 720 (clamped to 320..7680).
- density: 0.5 to 2, default 1. Scales the number of haze blobs, lines and dots. Lower it for 4K if a file gets large.
- Example: generate.html?seed=42&theme=dark&w=3840&h=2160&density=1
