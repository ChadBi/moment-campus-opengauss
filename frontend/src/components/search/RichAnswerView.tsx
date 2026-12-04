import React from 'react';
import { FileText, MapPin } from 'lucide-react';
import type { AICitation, PostListItem } from '../../types';

interface RichAnswerViewProps {
  content: string;
  streaming?: boolean;
  citations?: AICitation[];
  posts?: PostListItem[];
  onNavigatePost: (postId: number) => void;
  onNavigateLocation: (locationId: number) => void;
}

const INLINE_TOKEN_RE =
  /(\[(?:帖子|地点)\s*#\d+\]|\[[^\]]+\]\((?:https?:\/\/|\/)[^\s)]+\)|\*\*[^*\n]+\*\*|`[^`\n]+`|\*[^*\n]+\*)/g;

export const RichAnswerView: React.FC<RichAnswerViewProps> = ({
  content,
  streaming = false,
  citations = [],
  posts = [],
  onNavigatePost,
  onNavigateLocation,
}) => {
  const citationLookup = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const c of citations) {
      map.set(`${c.type}:${c.id}`, c.title);
    }
    for (const p of posts) {
      if (!map.has(`post:${p.id}`)) {
        map.set(`post:${p.id}`, p.title);
      }
      if (p.location?.id && p.location?.name && !map.has(`location:${p.location.id}`)) {
        map.set(`location:${p.location.id}`, p.location.name);
      }
    }
    return map;
  }, [citations, posts]);

  const renderInline = (text: string, keyPrefix: string): React.ReactNode[] => {
    const parts = text.split(INLINE_TOKEN_RE);
    return parts.map((part, idx) => {
      if (!part) return null;
      const key = `${keyPrefix}-${idx}`;

      // 1. [帖子#123] 或 [地点#45]
      const citeMatch = part.match(/^\[(帖子|地点)\s*#(\d+)\]$/);
      if (citeMatch) {
        const kind = citeMatch[1] === '地点' ? 'location' : 'post';
        const id = Number(citeMatch[2]);
        const title = citationLookup.get(`${kind}:${id}`);
        const label =
          kind === 'location'
            ? title || `地点#${id}`
            : title
            ? `帖子#${id} · ${title.length > 14 ? `${title.slice(0, 14)}…` : title}`
            : `帖子#${id}`;

        return (
          <button
            key={key}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              if (kind === 'location') {
                onNavigateLocation(id);
              } else {
                onNavigatePost(id);
              }
            }}
            title={title ? `${title}（点击查看详情）` : `点击查看${citeMatch[1]} #${id}`}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 mx-0.5 rounded-[6px] bg-lake/10 hover:bg-lake/20 text-lake text-[12px] font-medium align-baseline transition-colors cursor-pointer"
          >
            {kind === 'location' ? (
              <MapPin size={10} className="flex-shrink-0" />
            ) : (
              <FileText size={10} className="flex-shrink-0" />
            )}
            <span>{label}</span>
          </button>
        );
      }

      // 2. [文字](url)
      const linkMatch = part.match(/^\[([^\]]+)\]\(((?:https?:\/\/|\/)[^\s)]+)\)$/);
      if (linkMatch) {
        const [, linkText, href] = linkMatch;
        const postRoute = href.match(/^\/posts\/(\d+)/);
        const locRoute = href.match(/^\/locations\?location=(\d+)/);
        if (postRoute) {
          return (
            <button
              key={key}
              type="button"
              onClick={() => onNavigatePost(Number(postRoute[1]))}
              className="text-lake font-medium underline underline-offset-2 hover:text-lake-dark mx-0.5"
            >
              {linkText}
            </button>
          );
        }
        if (locRoute) {
          return (
            <button
              key={key}
              type="button"
              onClick={() => onNavigateLocation(Number(locRoute[1]))}
              className="text-lake font-medium underline underline-offset-2 hover:text-lake-dark mx-0.5"
            >
              {linkText}
            </button>
          );
        }
        return (
          <a
            key={key}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-lake underline underline-offset-2 hover:text-lake-dark"
          >
            {linkText}
          </a>
        );
      }

      // 3. **粗体**
      if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
        return (
          <strong key={key} className="font-semibold text-ink">
            {renderInline(part.slice(2, -2), `${key}-b`)}
          </strong>
        );
      }

      // 4. `行内代码`
      if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
        return (
          <code key={key} className="px-1.5 py-0.5 rounded bg-mist text-ink text-[12px] font-mono">
            {part.slice(1, -1)}
          </code>
        );
      }

      // 5. *斜体*
      if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
        return (
          <em key={key} className="italic text-ink-sub">
            {part.slice(1, -1)}
          </em>
        );
      }

      return <React.Fragment key={key}>{part}</React.Fragment>;
    });
  };

  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // 标题 #, ##, ###
    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const cls =
        level === 1
          ? 'text-[14.5px] font-semibold text-ink mt-2.5 mb-1'
          : 'text-[13.5px] font-semibold text-ink mt-2 mb-1';
      blocks.push(
        <div key={`h-${i}`} className={cls}>
          {renderInline(headingMatch[2], `h-${i}`)}
        </div>
      );
      i += 1;
      continue;
    }

    // 引用块 >
    if (trimmed.startsWith('> ')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('> ')) {
        quoteLines.push(lines[i].trim().slice(2));
        i += 1;
      }
      blocks.push(
        <blockquote
          key={`q-${i}`}
          className="border-l-2 border-lake/50 bg-lake/5 rounded-r-[8px] px-3 py-1.5 my-1.5 text-[13px] text-ink-sub leading-[1.65]"
        >
          {quoteLines.map((ql, qIdx) => (
            <div key={qIdx}>{renderInline(ql, `q-${i}-${qIdx}`)}</div>
          ))}
        </blockquote>
      );
      continue;
    }

    // 无序列表 - / * / •
    if (/^[-*•]\s+/.test(trimmed)) {
      const listItems: string[] = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        listItems.push(lines[i].trim().replace(/^[-*•]\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ul key={`ul-${i}`} className="my-1.5 space-y-1.5">
          {listItems.map((item, lIdx) => (
            <li key={lIdx} className="flex items-start gap-2 text-[13.5px] text-ink leading-[1.7]">
              <span className="w-1.5 h-1.5 rounded-full bg-lamp mt-2 flex-shrink-0" />
              <div className="flex-1 min-w-0">{renderInline(item, `ul-${i}-${lIdx}`)}</div>
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // 有序列表 1. / 2.
    if (/^\d+\.\s+/.test(trimmed)) {
      const listItems: { num: string; text: string }[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        const m = lines[i].trim().match(/^(\d+)\.\s+(.+)$/);
        if (m) listItems.push({ num: m[1], text: m[2] });
        i += 1;
      }
      blocks.push(
        <ol key={`ol-${i}`} className="my-1.5 space-y-1.5">
          {listItems.map((item, lIdx) => (
            <li key={lIdx} className="flex items-start gap-2 text-[13.5px] text-ink leading-[1.7]">
              <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-lake/12 text-lake text-[11px] font-semibold mt-0.5 flex-shrink-0">
                {item.num}
              </span>
              <div className="flex-1 min-w-0">{renderInline(item.text, `ol-${i}-${lIdx}`)}</div>
            </li>
          ))}
        </ol>
      );
      continue;
    }

    // 普通段落（合并连续普通行）
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^(#{1,3}\s+|>\s|[-*•]\s+|\d+\.\s+)/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    blocks.push(
      <p key={`p-${i}`} className="text-[13.5px] text-ink leading-[1.75] my-1.5">
        {paraLines.map((pl, pIdx) => (
          <React.Fragment key={pIdx}>
            {pIdx > 0 && <br />}
            {renderInline(pl, `p-${i}-${pIdx}`)}
          </React.Fragment>
        ))}
      </p>
    );
  }

  return (
    <div className="rich-answer">
      {blocks}
      {streaming && (
        <span className="inline-block w-1.5 h-4 ml-1 align-middle bg-lake animate-pulse rounded-sm" />
      )}
    </div>
  );
};
