import React, { useState } from 'react';

/**
 * Search box + pager for server-paged lists (GET /api/orders?page=&limit=&q=).
 * @param {{ page: number, totalPages: number, total?: number, onPage: (page: number) => void,
 *   onSearch?: (q: string) => void, searchPlaceholder?: string, labels?: { prev: string, next: string, page: string, search: string } }} props
 */
const ListPager = ({ page, totalPages, total, onPage, onSearch, searchPlaceholder, labels = {} }) => {
  const [text, setText] = useState('');
  const { prev = 'Previous', next = 'Next', search = 'Search' } = labels;
  const pages = Math.max(1, totalPages || 1);

  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      {onSearch ? (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            onSearch(text.trim());
          }}
        >
          <input
            type="search"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              if (!e.target.value) onSearch('');
            }}
            placeholder={searchPlaceholder}
            aria-label={search}
            className="w-56 sm:w-72 border border-gray-300 rounded-md px-3 py-2 text-sm"
          />
          <button type="submit" className="px-3 py-2 text-sm rounded-md border border-gray-300 bg-white hover:bg-gray-50">
            {search}
          </button>
        </form>
      ) : <span />}
      <div className="flex items-center gap-2 text-sm">
        <button
          type="button"
          disabled={page <= 1}
          onClick={() => onPage(page - 1)}
          className="px-3 py-1.5 rounded-md border border-gray-300 bg-white disabled:opacity-40"
        >
          {prev}
        </button>
        <span className="text-gray-600 whitespace-nowrap">
          {labels.page ? labels.page : `Page ${page} of ${pages}`}{total !== undefined ? ` · ${total}` : ''}
        </span>
        <button
          type="button"
          disabled={page >= pages}
          onClick={() => onPage(page + 1)}
          className="px-3 py-1.5 rounded-md border border-gray-300 bg-white disabled:opacity-40"
        >
          {next}
        </button>
      </div>
    </div>
  );
};

export default ListPager;
