import type { SVGProps } from 'react';

/**
 * Marca do Ygara (public/Ygara.svg): dois rios que se encontram formando
 * um Y sobre um quadrado arredondado escuro. O rio usa `currentColor` —
 * herda `--river` via `.brand > svg { color }`; o fundo da marca é um
 * gradiente entre --surface e --base.
 */
export default function Logo(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 768 768" fill="none" aria-hidden="true" {...props}>
      <defs>
        <linearGradient id="yg-bg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#17333C" />
          <stop offset="1" stopColor="#0E2329" />
        </linearGradient>
      </defs>
      <rect width="768" height="768" rx="166.4" fill="url(#yg-bg)" />
      <path fill="currentColor" d="
        M170.667 153.6 H256
        C256 180 266.5 205.5 285.5 224.5
        L349 288
        C364 303 375 316 384 330
        C393 316 404 303 419 288
        L482.5 224.5
        C501.5 205.5 512 180 512 153.6
        H597.333
        C597.333 203 576 251 538 289
        L474 353
        C443 384 426.667 414 426.667 448
        V512
        C426.667 557 410 601 384 640
        C358 601 341.333 557 341.333 512
        V448
        C341.333 414 325 384 294 353
        L230 289
        C192 251 170.667 203 170.667 153.6 Z" />
    </svg>
  );
}
