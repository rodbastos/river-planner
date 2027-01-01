import type { SVGProps } from 'react';

/**
 * Marca do Ygara: dois rios que se encontram formando um Y sobre um
 * quadrado arredondado escuro. O desenho usa `currentColor` no rio —
 * herda `--river` via `.brand > svg { color }` e o fundo da marca é
 * um gradiente entre --surface e --base.
 */
export default function Logo(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 64 64" fill="none" aria-hidden="true" {...props}>
      <defs>
        <linearGradient id="yg-bg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#17333c" />
          <stop offset="1" stopColor="#0e2329" />
        </linearGradient>
      </defs>
      <rect x="4" y="4" width="56" height="56" rx="15" fill="url(#yg-bg)" />
      <path
        d="M21 11C21 22.5 25.5 28.5 32 31C38.5 28.5 43 22.5 43 11"
        stroke="currentColor" strokeWidth="10"
      />
      <path
        d="M32 28C27.4 36 27 45.5 32 57C37 45.5 36.6 36 32 28Z"
        fill="currentColor"
      />
    </svg>
  );
}
