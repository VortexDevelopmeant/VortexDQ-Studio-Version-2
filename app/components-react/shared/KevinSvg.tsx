import React from 'react';

/** The VortexDQ Studio mark */
export default (p: { className?: string; style?: any }) => (
  <svg
    className={p.className}
    style={p.style}
    width="144"
    height="128"
    viewBox="48 32 182 180"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path
      d="M67 74L125 194L182 74"
      fill="none"
      stroke={p.style?.fill || 'white'}
      strokeWidth="32"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <circle cx="212" cy="50" r="15" fill={p.style?.fill || 'white'} />
  </svg>
);
