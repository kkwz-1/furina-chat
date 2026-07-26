from pathlib import Path

from PIL import Image, ImageDraw, ImageOps


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "src" / "renderer" / "public" / "avatars" / "furina.jpg"
OUTPUT_DIR = ROOT / "build"
ICON_SIZES = (16, 20, 24, 32, 40, 48, 64, 128, 256)


def create_master() -> Image.Image:
    source = ImageOps.exif_transpose(Image.open(SOURCE)).convert("RGB")
    width, height = source.size

    # The source is portrait artwork. This relative crop keeps the face, hat,
    # and blue silhouette legible down to tray-icon size.
    left = round(width * 0.17)
    top = round(height * 0.12)
    side = round(min(width * 0.62, height * 0.37))
    crop = source.crop((left, top, left + side, top + side))
    crop = ImageOps.fit(crop, (1024, 1024), Image.Resampling.LANCZOS)

    canvas = Image.new("RGBA", (1024, 1024), (0, 0, 0, 0))
    mask = Image.new("L", canvas.size, 0)
    mask_draw = ImageDraw.Draw(mask)
    mask_draw.rounded_rectangle(
        (24, 24, 1000, 1000),
        radius=210,
        fill=255,
    )
    canvas.paste(crop, (0, 0), mask)

    border = ImageDraw.Draw(canvas)
    border.rounded_rectangle(
        (25, 25, 998, 998),
        radius=210,
        outline=(105, 225, 255, 230),
        width=22,
    )
    return canvas


def main() -> None:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    master = create_master()
    master.save(OUTPUT_DIR / "icon.png", optimize=True)
    master.save(
        OUTPUT_DIR / "icon.ico",
        format="ICO",
        sizes=[(size, size) for size in ICON_SIZES],
    )
    master.resize((32, 32), Image.Resampling.LANCZOS).save(
        OUTPUT_DIR / "tray.png",
        optimize=True,
    )


if __name__ == "__main__":
    main()
