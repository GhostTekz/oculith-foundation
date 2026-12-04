import os, subprocess, sys
D = os.path.dirname(os.path.abspath(__file__)); G = os.path.join(D, 'gen')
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
def mono():
    # one-colour silhouette: card with the eye cut out, pupil, pencil with a gap around it
    return f'''<defs><mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="1024" height="1024">
<rect width="1024" height="1024" fill="#fff"/><g transform="{OUT}"><g transform="{PEN_T}" fill="#000" stroke="#000" stroke-width="44" stroke-linejoin="round"><rect x="-38" y="-250" width="76" height="300" rx="6"/><path d="M-38,50 L0,150 L38,50 Z"/></g></g></mask></defs>
<g transform="{OUT}"><g mask="url(#m)" transform="translate(-40,-26)"><g transform="{OUT}"><g transform="{CARD_T}"><path fill-rule="evenodd" fill="#fff" d="{CARD} {LENS}"/><circle cx="256" cy="256" r="20" fill="#fff"/></g></g></g>
<g transform="{PEN_T}" fill="#fff"><rect x="-38" y="-250" width="76" height="300" rx="6"/><path d="M-38,50 L0,150 L38,50 Z"/></g></g>'''
def svg(body, defs=DEFS, vb='0 0 1024 1024'):
    return f'<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="{vb}">{defs}{body}</svg>'
# adaptive layers: content scaled into the 66/108 safe circle, centred
S = 0.70
def adaptive(body):
    return f'<g transform="translate(512,512) scale({S}) translate(-512,-512)">{body}</g>'
files = {
 'full.svg': svg('<rect width="1024" height="1024" fill="url(#bg)"/>' + content()),
 'desktop.svg': svg('<rect x="64" y="64" width="896" height="896" rx="200" fill="url(#bg)"/><g transform="translate(512,512) scale(0.86) translate(-512,-512)">' + content() + '</g>'),
 'fg.svg': svg(adaptive(content())),
 'bg.svg': svg('<rect width="1024" height="1024" fill="url(#bg)"/>'),
 'mono.svg': svg(adaptive(mono()), defs=''),
}
for n, s in files.items(): open(os.path.join(G, n), 'w').write(s)
