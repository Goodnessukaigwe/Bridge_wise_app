import Link from "next/link";

export function LegalPage({ title, updated, children }: { title: string; updated: string; children: React.ReactNode }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-10 pt-6 text-[15px] leading-relaxed text-[#2F3D35]">
      <Link href="/" className="text-[14px] font-bold text-[#2F3D35] underline">
        Back to OnRecord
      </Link>
      <h1 className="mt-4 text-[26px] font-extrabold tracking-tight text-[#0F1A14]">{title}</h1>
      <p className="mt-1 text-[13px] text-[#6F7D75]">Last updated {updated}. This is a short placeholder until the full version is ready.</p>
      <div className="mt-5 flex flex-col gap-4 [&_h2]:mt-2 [&_h2]:text-[17px] [&_h2]:font-extrabold [&_h2]:text-[#0F1A14] [&_ul]:list-disc [&_ul]:pl-5">
        {children}
      </div>
    </div>
  );
}
