import React from 'react';

interface FaunexisLogoProps {
  className?: string;
}

export const FaunexisLogo: React.FC<FaunexisLogoProps> = ({ className = 'w-10 h-10' }) => {
  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <rect width="64" height="64" rx="14" className="fill-forest-800" />
      <path
        d="M15 23V18.5C15 16.567 16.567 15 18.5 15H23M41 15H45.5C47.433 15 49 16.567 49 18.5V23M49 41V45.5C49 47.433 47.433 49 45.5 49H41M23 49H18.5C16.567 49 15 47.433 15 45.5V41"
        stroke="#F4F6F4"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M24 40C24 29 33 22 41 22C41 31.5 35 40.5 25 40.5"
        stroke="#F4F6F4"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M24 40C28.5 36 33 31.5 37 26.5"
        stroke="#F4F6F4"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
    </svg>
  );
};
