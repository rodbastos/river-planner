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
        M150 153.6 H272
        C272 182 283 208 301 226
        L365 290
        C378 304 384 314 384 330
        C384 314 390 304 403 290
        L467 226
        C485 208 496 182 496 153.6
        H618
        C618 203 598 251 560 289
        L476 355
        C446 388 439 418 439 450
        V514
        C439 565 415 608 384 650
        C353 608 329 565 329 514
        V450
        C329 418 322 388 292 355
        L208 289
        C170 251 150 203 150 153.6 Z" />
    </svg>
  );
}
