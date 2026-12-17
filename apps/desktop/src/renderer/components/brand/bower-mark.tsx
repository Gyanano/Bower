import type * as React from "react";
import { cn } from "@/lib/utils";

export const BOWER_MARK_PATHS_64 = [
  "M32.5 17.5 L43.5 5.5 L54.5 9.8 L60.0 17.2 L46.8 23.2 Z",
  "M31.8 21.0 L35.6 22.3 L35.6 50.8 L4.0 60.5 Z",
  "M39.0 23.5 L50.6 27.4 L54.0 39.0 L39.0 60.0 Z",
] as const;

export const BOWER_MARK_PATHS_16 = [
  "M8.1 4.4 L10.9 1.4 L13.6 2.5 L15.1 4.3 L11.7 5.8 Z",
  "M7.9 5.3 L8.9 5.6 L8.9 12.8 L1.0 15.2 Z",
  "M9.8 5.9 L12.7 6.9 L13.6 9.8 L9.8 15.1 Z",
] as const;

export interface BowerMarkProps extends React.SVGProps<SVGSVGElement> {
  pixel?: boolean;
  title?: string;
}

export function BowerMark({ pixel = false, title = "Bower", className, ...props }: BowerMarkProps) {
  const paths = pixel ? BOWER_MARK_PATHS_16 : BOWER_MARK_PATHS_64;
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={pixel ? "0 0 16 16" : "0 0 64 64"}
      fill="currentColor"
      role={title ? "img" : undefined}
      aria-label={title || undefined}
      aria-hidden={title ? undefined : true}
      className={cn("shrink-0", className)}
      {...props}
    >
      {title ? <title>{title}</title> : null}
      {paths.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
