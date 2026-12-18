import { useState, useRef, useEffect } from "react"
import {
  type ColumnDef,
  type ColumnFiltersState,
  type RowData,
  type SortingState,
  type ColumnVisibilityState,
  type RowSelectionState,
  columnFilteringFeature,
  columnSizingFeature,
  columnVisibilityFeature,
  createFilteredRowModel,
  createPaginatedRowModel,
  createSortedRowModel,
  filterFns,
  flexRender,
  rowPaginationFeature,
  rowSelectionFeature,
  rowSortingFeature,
  sortFns,
  tableFeatures,
  useTable,
} from "@tanstack/react-table"
import { useVirtualizer } from "@tanstack/react-virtual"
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { ChevronLeft, ChevronRight, Columns3, Search } from "lucide-react"

const ROW_HEIGHT = 36

// TanStack Table v9 only exposes APIs for explicitly registered features.
// The full built-in filter/sort registries keep v8's `"auto"` fn resolution.
const dataTableFeatures = tableFeatures({
  columnFilteringFeature,
  columnSizingFeature,
  columnVisibilityFeature,
  rowPaginationFeature,
  rowSelectionFeature,
  rowSortingFeature,
  filteredRowModel: createFilteredRowModel(),
  sortedRowModel: createSortedRowModel(),
  paginatedRowModel: createPaginatedRowModel(),
  filterFns,
  sortFns,
})

export type DataTableFeatures = typeof dataTableFeatures
export type DataTableColumnDef<TData extends RowData> = ColumnDef<DataTableFeatures, TData>

interface DataTableProps<TData extends RowData> {
  columns: DataTableColumnDef<TData>[]
  data: TData[]
  searchKey?: string
  serverSearch?: { value: string; onChange: (value: string) => void }
  searchPlaceholder?: string
  toolbarActions?: React.ReactNode
  emptyState?: React.ReactNode
  onRowClick?: (row: TData) => void
  pageSize?: number
  enableVirtualization?: boolean
  enableSelection?: boolean
  onSelectionChange?: (selectedRows: TData[]) => void
  /** Default visibility for columns (e.g. hide rich/optional columns by default). */
  initialColumnVisibility?: ColumnVisibilityState
  /** localStorage key to persist column visibility across reloads. */
  columnVisibilityKey?: string
}

export function DataTable<TData extends RowData>({
  columns,
  data,
  searchKey,
  serverSearch,
  searchPlaceholder = "Search...",
  toolbarActions,
  emptyState,
  onRowClick,
  pageSize = 500,
  enableVirtualization = true,
  enableSelection = false,
  onSelectionChange,
  initialColumnVisibility,
  columnVisibilityKey,
}: DataTableProps<TData>) {
  const [sorting, setSorting] = useState<SortingState>([])
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([])
  const [columnVisibility, setColumnVisibility] = useState<ColumnVisibilityState>(() => {
    if (columnVisibilityKey) {
      try {
        const saved = localStorage.getItem(columnVisibilityKey)
        if (saved) return JSON.parse(saved)
      } catch { /* ignore */ }
    }
    return initialColumnVisibility ?? {}
  })
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({})
  const tableContainerRef = useRef<HTMLDivElement>(null)

  const previousData = useRef(data)
  useEffect(() => {
    const previous = previousData.current
    previousData.current = data
    // Index-based selections must never move to different backing records.
    if (Object.keys(rowSelection).some(key => rowSelection[key] && previous[Number(key)] !== data[Number(key)])) {
      setRowSelection({})
      onSelectionChange?.([])
    }
  }, [data, rowSelection, onSelectionChange])

  // Prepend select column if enabled
  const allColumns = enableSelection
    ? [
        {
          id: "select",
          header: ({ table: t }) => (
            <label className="gtm-checkbox-target">
              <input
                type="checkbox"
                aria-label="Select all"
                checked={t.getIsAllPageRowsSelected()}
                ref={(element) => {
                  if (element) element.indeterminate = t.getIsSomePageRowsSelected()
                }}
                onChange={(event) => t.toggleAllPageRowsSelected(event.target.checked)}
              />
            </label>
          ),
          cell: ({ row }) => (
            <label className="gtm-checkbox-target" onClick={(e) => e.stopPropagation()}>
              <input
                type="checkbox"
                aria-label={`Select row ${row.index + 1}`}
                checked={row.getIsSelected()}
                onChange={(event) => row.toggleSelected(event.target.checked)}
              />
            </label>
          ),
          enableSorting: false,
          enableHiding: false,
          size: 40,
        } satisfies DataTableColumnDef<TData>,
        ...columns,
      ]
    : columns

  const table = useTable({
    features: dataTableFeatures,
    data,
    columns: allColumns,
    // Only paginate client-side when NOT virtualizing. Manual pagination passes
    // every row through, matching v8 without a pagination row model.
    manualPagination: enableVirtualization,
    onSortingChange: setSorting,
    onColumnFiltersChange: updater => {
      setColumnFilters(updater)
      // Selection belongs to one filter scope. Never enrich hidden rows.
      if (Object.keys(rowSelection).length) {
        setRowSelection({})
        onSelectionChange?.([])
      }
    },
    onColumnVisibilityChange: (updater) => {
      setColumnVisibility((prev) => {
        const next = typeof updater === "function" ? updater(prev) : updater
        if (columnVisibilityKey) {
          try { localStorage.setItem(columnVisibilityKey, JSON.stringify(next)) } catch { /* ignore */ }
        }
        return next
      })
    },
    onRowSelectionChange: (updater) => {
      setRowSelection(updater)
      // Notify parent of selection changes
      if (onSelectionChange) {
        const next = typeof updater === "function" ? updater(rowSelection) : updater
        const selectedRows = Object.keys(next)
          .filter((k) => next[k])
          .map((k) => data[parseInt(k)])
          .filter(Boolean)
        onSelectionChange(selectedRows)
      }
    },
    initialState: {
      pagination: { pageIndex: 0, pageSize },
    },
    state: {
      sorting,
      columnFilters,
      columnVisibility,
      rowSelection,
    },
  })

  const { rows } = table.getRowModel()

  // Virtualizer — only active when enableVirtualization is true
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => tableContainerRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 20,
  })

  const virtualRows = enableVirtualization ? virtualizer.getVirtualItems() : null
  const totalSize = enableVirtualization ? virtualizer.getTotalSize() : 0

  const selectedCount = table.getFilteredSelectedRowModel().rows.length

  return (
    <div className="flex flex-col h-full">
      {/* Toolbar */}
      <div className="workbench-toolbar !py-3">
        {(serverSearch || searchKey) && (
          <div className="workbench-search max-sm:flex-[1_0_100%]">
            <Search aria-hidden="true" />
            <Input
              aria-label={searchPlaceholder}
              placeholder={searchPlaceholder}
              value={serverSearch?.value ?? (searchKey ? table.getColumn(searchKey)?.getFilterValue() as string : undefined) ?? ""}
              onChange={event => {
                if (serverSearch) {
                  if (Object.keys(rowSelection).length) {
                    setRowSelection({})
                    onSelectionChange?.([])
                  }
                  if (tableContainerRef.current) tableContainerRef.current.scrollTop = 0
                  serverSearch.onChange(event.target.value)
                } else if (searchKey) {
                  table.getColumn(searchKey)?.setFilterValue(event.target.value)
                }
              }}
              className="pl-8"
            />
          </div>
        )}
        <div className="flex flex-wrap items-center gap-1 flex-1 max-sm:basis-full">
          {toolbarActions}
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label="Columns" title="Columns" />}>
              <Columns3 aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {table
                .getAllColumns()
                .filter((column) => column.getCanHide())
                .map((column) => (
                  <DropdownMenuCheckboxItem
                    key={column.id}
                    className="capitalize"
                    checked={column.getIsVisible()}
                    onCheckedChange={(value) => column.toggleVisibility(!!value)}
                  >
                    {column.id}
                  </DropdownMenuCheckboxItem>
                ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* Table */}
      <div
        ref={tableContainerRef}
        className="flex-1 min-h-0 overflow-auto"
      >
        <Table>
          <TableHeader className="sticky top-0 z-10 bg-background">
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id}>
                {headerGroup.headers.map((header) => (
                  <TableHead key={header.id} style={{ width: header.getSize() }}>
                    {header.isPlaceholder
                      ? null
                      : flexRender(header.column.columnDef.header, header.getContext())}
                  </TableHead>
                ))}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {enableVirtualization && virtualRows && rows.length ? (
              <>
                {/* Top spacer */}
                {virtualRows.length > 0 && virtualRows[0].start > 0 && (
                  <tr style={{ height: virtualRows[0].start }} />
                )}
                {virtualRows.map((virtualRow) => {
                  const row = rows[virtualRow.index]
                  return (
                    <TableRow
                      key={row.id}
                      data-state={row.getIsSelected() && "selected"}
                      data-index={virtualRow.index}
                      className={onRowClick ? "cursor-pointer" : ""}
                      onClick={() => onRowClick?.(row.original)}
                      style={{ height: ROW_HEIGHT }}
                    >
                      {row.getVisibleCells().map((cell) => (
                        <TableCell key={cell.id}>
                          {flexRender(cell.column.columnDef.cell, cell.getContext())}
                        </TableCell>
                      ))}
                    </TableRow>
                  )
                })}
                {/* Bottom spacer */}
                {virtualRows.length > 0 && (
                  <tr style={{ height: totalSize - virtualRows[virtualRows.length - 1].end }} />
                )}
              </>
            ) : rows.length ? (
              rows.map((row) => (
                <TableRow
                  key={row.id}
                  data-state={row.getIsSelected() && "selected"}
                  className={onRowClick ? "cursor-pointer" : ""}
                  onClick={() => onRowClick?.(row.original)}
                >
                  {row.getVisibleCells().map((cell) => (
                    <TableCell key={cell.id}>
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </TableCell>
                  ))}
                </TableRow>
              ))
            ) : (
              <TableRow>
                <TableCell colSpan={allColumns.length} className="h-24 text-center text-muted-foreground">
                  {emptyState ?? "No results."}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between shrink-0 py-1 px-[var(--gtm-content-inset)]">
        <div className="text-xs text-muted-foreground">
          {selectedCount > 0 && (
            <>{selectedCount} of{" "}</>
          )}
          {table.getFilteredRowModel().rows.length} {table.getFilteredRowModel().rows.length === 1 ? "row" : "rows"}
        </div>
        {!enableVirtualization && (
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => table.previousPage()}
              disabled={!table.getCanPreviousPage()}
            >
              <ChevronLeft className="size-4" />
              Previous
            </Button>
            <div className="text-xs text-muted-foreground">
              Page {table.state.pagination.pageIndex + 1} of {table.getPageCount()}
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => table.nextPage()}
              disabled={!table.getCanNextPage()}
            >
              Next
              <ChevronRight className="size-4" />
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}
