"""Run with Python 3 and rsvg-convert to regenerate the launcher resources."""
from pathlib import Path
import subprocess
import xml.etree.ElementTree as ET

SOURCE = Path(__file__).resolve().parent
APP = SOURCE.parents[2]
RES = APP / 'src-tauri/gen/android/app/src/main/res'

# The desktop artwork keeps its own drawing tool.
CARD='M168,90 H344 Q362,90 362,108 V404 Q362,422 344,422 H168 Q150,422 150,404 V108 Q150,90 168,90 Z'
LENS='M256,146 Q348,256 256,366 Q164,256 256,146 Z'
CARD_T='translate(-40,-30) translate(327,222) scale(1.745) translate(-150,-90)'
PEN_T='translate(612.6,658.4) rotate(45)'
OUT='translate(40,26)'
DEFS='''<defs><linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#24262D"/><stop offset="1" stop-color="#121317"/></linearGradient>
<filter id="sh" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="10" stdDeviation="18" flood-color="#000" flood-opacity="0.45"/></filter></defs>'''
def content(shadow=True):
    return f'''<g {'filter="url(#sh)"' if shadow else ''}><g transform="{OUT}">
<g transform="{CARD_T}"><path d="{CARD}" fill="#F26B1F"/><path d="{LENS}" fill="#1B1C21"/><circle cx="256" cy="256" r="20" fill="#F26B1F"/></g>
<g transform="{PEN_T}">
 <g stroke="#17181C" stroke-width="22" stroke-linejoin="round"><rect x="-38" y="-250" width="76" height="300" rx="6" fill="#17181C"/><path d="M-38,50 L0,150 L38,50 Z" fill="#17181C"/></g>
 <rect x="-38" y="-250" width="76" height="42" rx="6" fill="#F26B1F"/><rect x="-38" y="-208" width="76" height="30" fill="#9AA0AA"/>
 <rect x="-38" y="-178" width="76" height="228" fill="#F4F4F5"/><rect x="-13" y="-178" width="26" height="228" fill="#E2E3E6"/>
 <path d="M-38,50 L0,150 L38,50 Z" fill="#EBCFA8"/><path d="M-12.5,117 L0,150 L12.5,117 Z" fill="#1B1C21"/>
</g></g></g>'''
def svg(body, defs=DEFS, vb='0 0 1024 1024'):
    return f'<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="{vb}">{defs}{body}</svg>'


def eye(size, fill):
    # Use the original eye path, including the pupil and transparent lens.
    return (f'<g transform="translate(512 512) scale({size / 332}) translate(-256 -256)">'
            f'<path fill-rule="evenodd" fill="{fill}" d="{mark.attrib["d"]}"/></g>')


def render(folder, name, body, size):
    subprocess.run(['rsvg-convert', '-w', str(size), '-h', str(size),
                    '-o', str(folder / f'ic_launcher{name}.png')], input=body.encode(), check=True)


mark = ET.parse(APP / 'public/community-icon.svg').find('{http://www.w3.org/2000/svg}path')
orange = mark.attrib['fill']
# A centred 54 dp high eye fits in the adaptive icon's 66 dp safe circle.
adaptive_height = 1024 * 54 / 108
backdrop = '<rect width="1024" height="1024" fill="url(#bg)"/>'
legacy_eye = eye(704, orange)
round_icon = svg('<circle cx="512" cy="512" r="512" fill="url(#bg)"/>' + legacy_eye)
files = {
    'full.svg': svg(backdrop + legacy_eye),
    'desktop.svg': svg('<rect x="64" y="64" width="896" height="896" rx="200" fill="url(#bg)"/><g transform="translate(512,512) scale(0.86) translate(-512,-512)">' + content() + '</g>'),
    'fg.svg': svg(eye(adaptive_height, orange), defs=''),
    'bg.svg': svg(backdrop),
    'mono.svg': svg(eye(adaptive_height, '#fff'), defs=''),
}
for name, body in files.items():
    (SOURCE / name).write_text(body)

for density, scale in [('mdpi', 1), ('hdpi', 1.5), ('xhdpi', 2), ('xxhdpi', 3), ('xxxhdpi', 4)]:
    folder = RES / f'mipmap-{density}'
    render(folder, '', files['full.svg'], int(48 * scale))
    render(folder, '_round', round_icon, int(48 * scale))
    render(folder, '_foreground', files['fg.svg'], int(108 * scale))
    render(folder, '_background', files['bg.svg'], int(108 * scale))
    render(folder, '_monochrome', files['mono.svg'], int(108 * scale))
