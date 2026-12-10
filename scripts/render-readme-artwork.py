"""Render the README terminal bot, its looping GIF, and a static end state."""

import argparse
from math import dist
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


ASSETS = Path(__file__).resolve().parents[1] / "docs" / "assets"
WIDTH, HEIGHT = 960, 480
RESAMPLE = Image.Resampling.LANCZOS

TERMINALS = (
    {
        "bounds": (44, 72, 330, 211),
        "name": "Staging",
        "kind": "SSH",
        "accent": "#77ccff",
        "command": "./check-health",
        "output": ("HTTP 200",),
        "route": ((405, 178), (378, 178), (378, 140), (330, 140)),
        "starts": 0.30,
    },
    {
        "bounds": (630, 72, 916, 211),
        "name": "App",
        "kind": "SSH",
        "accent": "#b5a7ff",
        "command": "tail app.log",
        "output": ("INFO server ready",),
        "route": ((555, 178), (582, 178), (582, 140), (630, 140)),
        "starts": 1.95,
    },
    {
        "bounds": (337, 313, 623, 452),
        "name": "Report",
        "kind": "LOCAL",
        "accent": "#70f2c4",
        "command": "tee report.md",
        "output": ("staging: OK", "app: OK"),
        "route": ((480, 252), (480, 313)),
        "starts": 3.60,
    },
)


def robot(size, active_color="#70f2c4"):
    # Draw at a fixed, supersampled size so the PNG and the animation share a face.
    image = Image.new("RGBA", (384, 384))
    draw = ImageDraw.Draw(image)

    def rect(bounds, radius, fill, outline=None, width=1):
        draw.rounded_rectangle(
            tuple(n * 4 for n in bounds), radius * 4, fill, outline, width * 4
        )

    def line(points, fill, width):
        draw.line([(x * 4, y * 4) for x, y in points], fill, width * 4, joint="curve")

    rect((1, 1, 95, 95), 22, "#142237", "#355675", 2)
    rect((6, 6, 90, 90), 18, "#101c2e", "#263d58")
    line(((12, 23), (12, 14), (22, 14)), "#477497", 2)
    line(((74, 83), (84, 83), (84, 73)), "#477497", 2)
    line(((48, 31), (48, 18)), active_color, 2)
    rect((44, 12, 52, 20), 4, active_color)
    rect((14, 43, 25, 58), 4, "#2b4561", "#6390ae")
    rect((71, 43, 82, 58), 4, "#2b4561", "#6390ae")
    rect((21, 29, 75, 69), 13, "#b6d6e7", "#e0f3ff")
    rect((25, 33, 71, 65), 10, "#091523", "#477497")
    line(((34, 43), (42, 49), (34, 55)), active_color, 3)
    line(((49, 55), (61, 55)), active_color, 3)
    rect((35, 74, 61, 79), 2, "#31536b")
    rect((43, 74, 53, 79), 2, active_color)
    return image.resize((size, size), RESAMPLE)


def make_background():
    image = Image.new("RGB", (WIDTH, HEIGHT), "#0a1423")
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle((1, 1, WIDTH - 2, HEIGHT - 2), 25, "#0e192a", "#28425a", 2)
    for x in range(24, WIDTH - 20, 24):
        for y in range(24, HEIGHT - 20, 24):
            draw.point((x, y), fill="#2a465f")
    return image


def point_on_path(points, fraction):
    segments = tuple(zip(points, points[1:]))
    lengths = [dist(a, b) for a, b in segments]
    target = sum(lengths) * fraction
    for (a, b), length in zip(segments, lengths):
        if target <= length:
            return tuple(start + (end - start) * target / length for start, end in zip(a, b))
        target -= length
    return points[-1]


def draw_route(draw, terminal, phase):
    points = terminal["route"]
    accent = terminal["accent"]
    done = phase >= 1.42
    active = 0 <= phase < 1.42
    draw.line(points, fill="#345670" if active or done else "#263c52", width=3, joint="curve")
    if active:
        progress = min(1, phase / 0.52) if phase < 0.93 else max(0, 1 - (phase - 0.93) / 0.49)
        x, y = point_on_path(points, progress)
        draw.ellipse((x - 7, y - 7, x + 7, y + 7), fill="#2a5168")
        draw.ellipse((x - 3, y - 3, x + 3, y + 3), fill=accent)
    x, y = points[-1]
    draw.ellipse((x - 3, y - 3, x + 3, y + 3), fill=accent if active or done else "#4a6580")


def draw_terminal(draw, terminal, phase, fonts):
    x, y, right, bottom = terminal["bounds"]
    label, mono = fonts
    accent = terminal["accent"]
    running = 0 <= phase < 1.42
    complete = phase >= 1.42
    border = accent if running else "#39636c" if complete else "#385471"
    draw.rounded_rectangle((x, y, right, bottom), 14, "#101d2e", border, 2)
    draw.rounded_rectangle((x + 2, y + 2, right - 2, y + 41), 12, "#1c2c44")
    draw.rectangle((x + 2, y + 24, right - 2, y + 41), fill="#1c2c44")
    draw.line((x + 2, y + 41, right - 2, y + 41), fill=border)
    draw.ellipse((x + 14, y + 17, x + 23, y + 26), fill=accent if running or complete else "#6a88a3")
    draw.text((x + 34, y + 21), terminal["name"], font=label, anchor="lm", fill="#edf5ff")
    draw.text((right - 15, y + 21), terminal["kind"], font=mono, anchor="rm", fill="#b3c8df")

    command = terminal["command"]
    if phase >= 0.34:
        command = command[: max(1, int(len(command) * min(1, (phase - 0.34) / 0.32)))]
    else:
        command = "▏"
    draw.text((x + 17, y + 65), "$", font=mono, anchor="lm", fill=accent)
    draw.text((x + 42, y + 65), command, font=mono, anchor="lm", fill="#e5effb")
    if phase >= 0.82:
        for index, line in enumerate(terminal["output"]):
            draw.text((x + 17, y + 91 + index * 23), line, font=mono, anchor="lm", fill="#a3efce")
    if complete:
        draw.rounded_rectangle((right - 36, bottom - 34, right - 13, bottom - 11), 6, "#21423f")
        draw.line(
            ((right - 31, bottom - 23), (right - 26, bottom - 18), (right - 18, bottom - 27)),
            fill="#a3efce",
            width=2,
        )


def make_frame(background, bots, fonts, seconds):
    frame = background.copy()
    draw = ImageDraw.Draw(frame)
    bot = bots[None]
    for terminal in TERMINALS:
        phase = seconds - terminal["starts"]
        draw_route(draw, terminal, phase)
        draw_terminal(draw, terminal, phase, fonts)
        if 0 <= phase < 1.42:
            bot = bots[terminal["accent"]]
    frame.paste(bot, (405, 103), bot)
    return frame


def render(font_dir):
    fonts = (
        ImageFont.truetype(str(font_dir / "DejaVuSans-Bold.ttf"), 18),
        ImageFont.truetype(str(font_dir / "DejaVuSansMono.ttf"), 19),
    )
    robot(192).save(ASSETS / "terminal-bot.png", optimize=True)
    bots = {terminal["accent"]: robot(150, terminal["accent"]) for terminal in TERMINALS}
    bots[None] = robot(150)
    background = make_background()
    frames = [make_frame(background, bots, fonts, i * 0.17) for i in range(31)]
    frames[-1].save(ASSETS / "robot-multitask.png", optimize=True)

    # Use one palette for the loop so colors stay steady between frames.
    sample = Image.new("RGB", (240 * 6, 120 * 6))
    for index, frame in enumerate(frames):
        sample.paste(frame.resize((240, 120), RESAMPLE), ((index % 6) * 240, (index // 6) * 120))
    palette = sample.quantize(colors=256)
    indexed = [frame.quantize(palette=palette, dither=Image.Dither.NONE) for frame in frames]
    indexed[0].save(
        ASSETS / "robot-multitask.gif",
        save_all=True,
        append_images=indexed[1:],
        duration=[170] * 30 + [1450],
        loop=0,
        disposal=1,
        optimize=True,
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--font-dir", type=Path, default=Path("/usr/share/fonts/truetype/dejavu"),
        help="directory containing DejaVuSans-Bold.ttf and DejaVuSansMono.ttf",
    )
    render(parser.parse_args().font_dir)
