"use client";

import * as React from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { cn } from "@/lib/utils";

export type MagneticButtonVariant = "primary" | "secondary" | "glass" | "ghost" | "dark";
export type MagneticButtonSize = "sm" | "md" | "lg" | "icon";

export interface MagneticButtonProps
  extends Omit<
    React.ButtonHTMLAttributes<HTMLButtonElement>,
    "onAnimationStart" | "onDrag" | "onDragStart" | "onDragEnd"
  > {
  children: React.ReactNode;
  variant?: MagneticButtonVariant;
  size?: MagneticButtonSize;
  strength?: number;
  scaleOnHover?: number;
}

const VARIANT_CLASSES: Record<MagneticButtonVariant, string> = {
  primary: "smooth-button-primary",
  secondary:
    "bg-secondary text-secondary-foreground border border-border hover:bg-accent",
  glass:
    "border border-border bg-card text-foreground shadow-xs hover:bg-accent/70",
  ghost:
    "bg-transparent text-foreground hover:bg-accent",
  dark:
    "bg-[#1D1D1F] text-[#F5F5F7] dark:bg-[#F5F5F7] dark:text-[#1D1D1F] shadow-xs hover:opacity-92",
};

const SIZE_CLASSES: Record<MagneticButtonSize, string> = {
  sm: "h-8 px-3 text-[12.5px] rounded-lg",
  md: "h-9 px-4 text-[13.5px] rounded-lg",
  lg: "h-10.5 px-5 text-[14px] rounded-lg",
  icon: "size-9 rounded-lg p-0",
};

const CONTENT_GAP: Record<MagneticButtonSize, string> = {
  sm: "gap-1.5",
  md: "gap-2",
  lg: "gap-2",
  icon: "gap-0",
};

export const MagneticButton = React.forwardRef<HTMLButtonElement, MagneticButtonProps>(
  function MagneticButton(
    {
      children,
      variant = "primary",
      size = "md",
      strength: _strength,
      scaleOnHover: _scaleOnHover,
      disabled = false,
      type = "button",
      className,
      ...props
    },
    forwardedRef,
  ) {
    const prefersReducedMotion = useReducedMotion();
    const contentKey =
      typeof children === "string" || typeof children === "number"
        ? String(children)
        : "content";

    return (
      <motion.button
        ref={forwardedRef}
        type={type}
        disabled={disabled}
        whileTap={disabled || prefersReducedMotion ? undefined : { scale: 0.975 }}
        transition={{ duration: 0.1 }}
        className={cn(
          "relative inline-flex min-w-0 shrink-0 cursor-pointer items-center justify-center font-medium tracking-[-0.01em] whitespace-nowrap transition-[color,background-color,border-color,box-shadow,filter] duration-150 outline-none select-none",
          "focus-visible:apple-ring disabled:pointer-events-none disabled:opacity-45",
          VARIANT_CLASSES[variant],
          SIZE_CLASSES[size],
          CONTENT_GAP[size],
          className,
        )}
        {...props}
      >
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span
            key={contentKey}
            initial={prefersReducedMotion ? false : { opacity: 0.85, y: 1 }}
            animate={{ opacity: 1, y: 0 }}
            exit={prefersReducedMotion ? undefined : { opacity: 0.85, y: -1 }}
            transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
            className={cn("inline-flex min-w-0 items-center justify-center", CONTENT_GAP[size])}
          >
            {children}
          </motion.span>
        </AnimatePresence>
      </motion.button>
    );
  },
);
