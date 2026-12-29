import {createContext, useContext} from "react";

/** True when a page is shown inside another page's tab, so its own title is hidden. */
export const EmbeddedPageContext = createContext(false);

type PageHeaderProps = {
  /** Kept for existing callers; the redesign shows the title alone. */
  kicker?: string;
  title: string;
  description?: string;
  action?: React.ReactNode;
};

/** Page heading for older pages, matching PageTitle in components/ui. */
export function PageHeader({title, description, action}: PageHeaderProps) {
  const embedded = useContext(EmbeddedPageContext);
  if (embedded) {
    if (!description && !action) return null;
    return (
      <div className="flex flex-wrap items-center justify-between gap-3">
        {description ? <p className="max-w-[640px] text-[14px] text-muted">{description}</p> : <span />}
        {action ? <div className="flex min-w-0 flex-wrap gap-2">{action}</div> : null}
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0 flex-[1_1_420px]">
        <h1 className="text-[30px] font-semibold leading-[1.1] tracking-[-0.035em] text-fg md:text-[38px]">{title}</h1>
        {description ? <p className="mt-2 max-w-[640px] text-[15px] text-muted">{description}</p> : null}
      </div>
      {action ? <div className="flex min-w-0 flex-wrap gap-2">{action}</div> : null}
    </div>
  );
}
