// Original two-ink campus print. Keep this markup static: it is shared by
// the public HTML responses and the authenticated masthead.
const windows = Array.from({ length: 22 }, (_, i) => {
  const x = 117 + i * 19;
  if (x > 258 && x < 376) return "";
  return `<path d="M${x} 222v-17h8v17z m0 26v-17h8v17z m0 27v-13a4 4 0 0 1 8 0v13z"/>`;
}).join("");

const trees = [
  38, 65, 86, 108, 141, 167, 209, 431, 480, 497, 522, 550, 579, 606,
]
  .map((x, i) => {
    const h = 25 + ((i * 43) % 52);
    return `<g transform="translate(${x} ${284 + (i % 4) * 3})"><path d="M0 0v-${h}" stroke="#234863" stroke-width="3"/><ellipse cy="-${h * 0.64}" rx="${h * 0.3}" ry="${h * 0.55}" fill="${["#486f73", "#315764", "#749690"][i % 3]}"/><path d="M0 -6v-${h * 0.73}m0 ${h * 0.4}l-7 -10m7 5l7 -10" stroke="#e1e6d9" opacity=".65" fill="none"/></g>`;
  })
  .join("");

export const campusPrint = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" aria-hidden="true" focusable="false" width="640" height="360">
<circle cx="434" cy="113" r="77" fill="#efbb77"/>
<path d="M48 120h90l12-7h52m237 13h91l16 6h46M348 69h45l13-5h55M74 164h68" stroke="#98b2ba" fill="none" stroke-width="2"/>
<path d="M169 79q9 -3 16 6q4 -11 14 -11m-67 24q7 -2 12 5q5 -8 12 -7m52 -44q9 1 12 7q5 -8 13 -7" fill="none" stroke="#254766" stroke-width="2.5"/>
<path fill="#d2deda" d="M12 249Q86 155 151 186T272 180T422 182Q510 191 555 159L628 243V277H12Z"/>
<path fill="#9bb7b7" d="M19 262Q94 196 179 205T345 213Q460 221 530 195L614 261Z"/>
<g stroke="#234863" stroke-width="2" stroke-linejoin="round">
<path fill="#faf3de" d="M104 191h432v93H104z"/>
<path fill="#52738b" d="M96 196l24-26h400l24 26z"/>
<path d="M101 199h438m-435 27h432m-432 26h432m-432 27h432"/>
<g fill="#365675" stroke="none">${windows}</g>
<path fill="#faf3de" d="M280 179V96h80v83M289 96V76h62v20"/>
<path fill="#234863" d="M278 96h84v6h-84zM286 76q34-65 68 0z"/>
<path d="M320 43V13m-7 38q6-13 14 0" fill="none"/>
<path fill="#af7142" stroke="none" d="M321 14l23 6-23 6z"/>
<path d="M299 81v12m10-12v12m11-12v12m11-12v12m10-12v12M286 106v58m68-58v58"/>
<circle cx="320" cy="132" r="22" fill="#fffaf0" stroke-width="4"/>
<path d="M309 126l11 6 8-13" fill="none" stroke-width="3"/>
<path fill="#f7efd8" d="M256 199h128v86H256z"/>
<path fill="#284966" d="M265 214h110v64H265z"/>
<path fill="#faf3de" d="M243 203l77-44 77 44zM250 204h140v10H250z"/>
<path fill="#638297" d="M265 197l55-30 55 30z"/>
<circle cx="320" cy="185" r="6" fill="#e3b471"/>
${[257, 280, 303, 326, 349, 372].map((x) => `<path fill="#fff8e7" d="M${x} 214h12l-2 7v52l2 6h-12l2-6v-52z"/>`).join("")}
<path fill="#ddd6c6" d="M249 279h142v5H249zM241 284h158v5H241zM233 289h174v5H233z"/>
</g>
${trees}
<path fill="#264968" d="M8 298q42-20 108-10t121 5h167q85-11 121-6t108 11z"/>
<path stroke="#73959d" stroke-width="2" d="M64 307h198m17 2h82m17-2h206M129 316h118m145 1h132m-345 8h102m70 0h111m-225 9h65m37 0h63"/>
<path stroke="#c18b54" stroke-width="2" d="M275 316h95m-75 9h40m-29 17h33"/>
</svg>`;
