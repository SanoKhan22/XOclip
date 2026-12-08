"use client";

import { ArrowDownWideNarrow, Check, Copy, Download, Filter, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { SelKey, Selection } from "./selection";

// The built-in `vbar()` swaps its Filter and Sort buttons for a selection bar. The labels, order and disabled
// rules are copied from it so the two pages read the same.
export function SelectionBar({ mode, selectable = true, selection, allPicked, canDownload, canDelete, onSelect, onSelectAll, onUnselectAll,
  onDownload, onDelete, onDuplicate, onCancel, onFilter, onSort, filterCount, filterOpen, sortOpen }: {
  mode: boolean;
  selectable?: boolean;
  selection: Selection;
  allPicked: boolean;
  canDownload: boolean;
  canDelete: boolean;
  onSelect: () => void;
  onSelectAll: () => void;
  onUnselectAll: () => void;
  onDownload: () => void;
  onDelete: () => void;
  onDuplicate?: () => void;
  onCancel: () => void;
  onFilter: () => void;
  onSort: () => void;
  filterCount: number;
  filterOpen: boolean;
  sortOpen: boolean;
}) {
  if (mode) {
    return (
      <div className="selection-bar selection-group" role="group" aria-label="Selection">
        <span className="selection-count"><b>{selection.size}</b> selected</span>
        <Button type="button" variant="secondary" className="px-2" onClick={allPicked ? onUnselectAll : onSelectAll}>
          {allPicked ? "Unselect all" : "Select all"}
        </Button>
        <Button type="button" variant="secondary" className="px-2" disabled={!canDownload} onClick={onDownload}>
          <Download size={15} aria-hidden="true" /> Download
        </Button>
        {onDuplicate && <Button type="button" variant="secondary" className="px-2" disabled={!canDelete} onClick={onDuplicate}>
          <Copy size={15} aria-hidden="true" /> Duplicate
        </Button>}
        <Button type="button" className="account-danger px-2" disabled={!canDelete} onClick={onDelete}>
          <Trash2 size={15} aria-hidden="true" /> Delete
        </Button>
        <Button type="button" variant="quiet" className="px-2" onClick={onCancel}>Cancel</Button>
      </div>
    );
  }
  return (
    <div className="selection-tools" role="group" aria-label="Library actions">
      {selectable && <Button type="button" variant="secondary" className="px-2" onClick={onSelect}>
        <Check size={15} aria-hidden="true" /> Select
      </Button>}
      <Button type="button" variant="secondary" aria-expanded={filterOpen} aria-controls="video-filters" onClick={onFilter}>
        <Filter size={15} aria-hidden="true" /> Filter{filterCount > 0 && ` ${filterCount}`}
      </Button>
      <Button type="button" variant="secondary" aria-expanded={sortOpen} aria-controls="video-sort" onClick={onSort}>
        <ArrowDownWideNarrow size={15} aria-hidden="true" /> Sort
      </Button>
    </div>
  );
}

// The checkbox that appears on a card in selection mode. The built-in labels it "Select this video" or
// "Select this clip", which is also its accessible name.
export function SelectBox({ label, checked, onChange }: { label: string; checked: boolean; onChange: (next: boolean) => void }) {
  return (
    <label className="select-box" title={label}>
      <input type="checkbox" checked={checked} aria-label={label} onChange={(event) => onChange(event.target.checked)} />
    </label>
  );
}

export function isSelected(selection: Selection, key: SelKey) {
  return selection.has(key);
}
