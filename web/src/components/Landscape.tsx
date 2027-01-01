/**
 * Paisagem do hero da home — a mesma arte do `valley.svg` do painel,
 * inline para esticar em tela cheia (slice) e compor o HTML pré-renderizado.
 * O fundido para --base fica no overlay `.home-hero::after`, então aqui o
 * topo (céu + sol) é sempre preservado.
 */
export default function Landscape() {
  return (
    <svg viewBox="0 0 320 116" preserveAspectRatio="xMidYMin slice" aria-hidden="true">
      <defs>
        <linearGradient id="ls-sky" x2="0" y2="1">
          <stop stopColor="#183442" /><stop offset="1" stopColor="#428384" />
        </linearGradient>
        <path id="ls-pine" d="M0 0l-3 8h1l-3 6h2l-4 7H7l-4-7h2L2 8h1Z" />
        <g id="ls-wood">
          <use href="#ls-pine" x="6" y="8" /><use href="#ls-pine" x="14" /><use href="#ls-pine" x="21" y="5" /><use href="#ls-pine" x="27" y="10" />
        </g>
      </defs>
      <path fill="url(#ls-sky)" d="M0 0h320v116H0z" />
      <circle cx="183" cy="42" r="21" fill="#ffcc83" />
      <path stroke="#b9e4d9" opacity=".55" d="M38 22h33m-22 4h35m110 6h34m-84 10h47m12-15h10" />
      <path fill="#417777" d="M0 57l65-19 16 5 35-19 33 22 13-4 29 11 35-19 12 3 34-16 48 28v67H0z" />
      <path fill="#72a69a" d="M82 43l34-19 33 22-29-13 4 5-12-5-6 5 2-5zM200 49l26-15 12 3-14 1z" />
      <path fill="#255660" d="M0 20l64 19 51 22 25-5 28 10 34-13 29 1 48-22 41-9v93H0z" />
      <path fill="#163c48" d="M0 36q53 26 98 26l64 8 87-11 71-26v83H0z" />
      <path fill="#74dfc6" d="M133 68q101 2 21 9t37 5q103 0-31 34H88q219-38 71-30t-13-12q65-3-13-6" />
      <g fill="#102935">
        <path d="M0 52l132 35-65 29H0zm320-8-119 29 60 12-44 31h103z" />
        <use href="#ls-wood" transform="translate(0 13) scale(2.3)" /><use href="#ls-wood" x="55" y="55" /><use href="#ls-wood" x="79" y="62" />
        <use href="#ls-wood" transform="translate(265 10) scale(2.4)" /><use href="#ls-wood" x="243" y="44" /><use href="#ls-wood" x="226" y="55" />
      </g>
    </svg>
  );
}
