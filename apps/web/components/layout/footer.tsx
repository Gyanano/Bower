import Image from "next/image";
import type { CopyDictionary } from "@/lib/i18n";

export function Footer({ copy }: { copy: CopyDictionary }) {
  return (
    <footer className="mx-auto mt-8 w-full max-w-[1600px] min-w-0 px-4 py-5 sm:px-6 lg:px-8">
      <div className="flex flex-col items-start justify-between gap-3 border-t border-border/70 pt-4 sm:flex-row sm:items-center">
        <div className="flex min-w-0 items-center gap-2.5">
          <Image
            src="/BowerLogo.png"
            alt="Bower"
            width={20}
            height={20}
            className="shrink-0 rounded-md opacity-85"
          />
          <span className="text-[12px] font-semibold tracking-tight text-foreground/85">
            {copy.footerBrand}
          </span>
          <span className="hidden text-[12px] text-muted-foreground md:inline">
            · {copy.footerTagline}
          </span>
        </div>
      </div>
    </footer>
  );
}
