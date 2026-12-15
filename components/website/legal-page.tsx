import { SiteHeaderWrapper as SiteHeader } from "@/components/website/site-header-wrapper";
import { SiteFooter } from "@/components/website/site-footer";
import type { LegalBlock, LegalPage } from "@/lib/content/legal";

// The text is the client's own (lib/content/*, copied from login2), so its
// inline <strong> / <em> / <a> / <br /> are rendered as they are.
const html = (b: { html: string }) => ({ __html: b.html });
// Headings carry their text as HTML: the plain text for the "On this page" list
const plain = (s: string) => s.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

/** Consecutive list items become one list (a newList item starts another). */
function group(blocks: LegalBlock[]): (LegalBlock | LegalBlock[])[] {
  const out: (LegalBlock | LegalBlock[])[] = [];
  for (const b of blocks) {
    const last = out[out.length - 1];
    if (b.tag === "li" && Array.isArray(last) && !b.newList) last.push(b);
    else out.push(b.tag === "li" ? [b] : b);
  }
  return out;
}

export function LegalPageView({ page }: { page: LegalPage }) {
  // "On this page": the headings with an anchor, as login2 builds it (h2 and h3)
  const toc = page.blocks.filter((b) => (b.tag === "h2" || b.tag === "h3") && b.id);
  const parts = toc.some((b) => b.tag === "h2");   // sections indented under their part
  return (
    <>
      <SiteHeader variant="solid" />

      <main className="max-w-6xl mx-auto px-6 py-16">
        <header className="max-w-3xl mb-12">
          <p className="text-xs font-semibold tracking-widest uppercase text-gray-500 mb-3">Legal</p>
          <h1 className="text-3xl sm:text-4xl font-bold text-gray-900 mb-4">
            {page.title} <em className="font-serif font-normal italic">{page.titleEm}</em>
          </h1>
          <p className="text-sm text-gray-600 leading-relaxed" dangerouslySetInnerHTML={html({ html: page.lead })} />
          {page.jump && (
            <div className="flex flex-wrap gap-3 mt-6">
              {page.jump.map((j) => (
                <a key={j.href} href={j.href}
                  className="inline-flex items-center rounded-full border border-gray-300 px-4 py-2 text-sm text-[#1b3b6f] hover:bg-gray-50 transition-colors">
                  {j.label}
                </a>
              ))}
            </div>
          )}
        </header>

        <div className="lg:grid lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-12">
          <aside className="hidden lg:block">
            <nav className="sticky top-28 max-h-[calc(100vh-8rem)] overflow-y-auto text-sm">
              <p className="text-xs font-semibold tracking-widest uppercase text-gray-500 mb-3">On this page</p>
              <ul className="space-y-2">
                {toc.map((b) => (
                  <li key={b.id} className={b.tag === "h2" ? "font-semibold text-gray-900 pt-2" : parts ? "pl-3" : ""}>
                    <a href={`#${b.id}`} className="text-gray-600 hover:text-[#1b3b6f]">{plain(b.html)}</a>
                  </li>
                ))}
              </ul>
            </nav>
          </aside>

          <article className="max-w-3xl min-w-0 break-words text-sm text-gray-700 leading-relaxed [&_a]:text-[#1b3b6f] [&_a]:underline [&_strong]:font-semibold [&_strong]:text-gray-900 [&_[id]]:scroll-mt-28">
            {group(page.blocks).map((b, i) => {
              if (Array.isArray(b)) {
                return (
                  <ul key={i} className="list-disc pl-5 space-y-1.5 mb-4">
                    {b.map((li, j) => <li key={j} dangerouslySetInnerHTML={html(li)} />)}
                  </ul>
                );
              }
              const id = b.id;
              if (b.tag === "h2") {
                return <h2 key={i} id={id} className={`text-xl font-bold text-gray-900 mb-6 ${i === 0 ? "" : "mt-14 pt-10 border-t border-gray-200"}`} dangerouslySetInnerHTML={html(b)} />;
              }
              if (b.tag === "h3") return <h3 key={i} id={id} className="text-base font-bold text-gray-900 mt-10 mb-3" dangerouslySetInnerHTML={html(b)} />;
              if (b.tag === "h4") return <h4 key={i} id={id} className="text-xs font-semibold tracking-widest uppercase text-gray-500 mt-6 mb-2" dangerouslySetInnerHTML={html(b)} />;
              if (b.addr) return <p key={i} className="inline-block mb-4 rounded-xl border border-gray-200 bg-gray-50 px-5 py-4 leading-7 text-gray-800" dangerouslySetInnerHTML={html(b)} />;
              return <p key={i} className="mb-4" dangerouslySetInnerHTML={html(b)} />;
            })}
          </article>
        </div>
      </main>

      <SiteFooter />
    </>
  );
}
