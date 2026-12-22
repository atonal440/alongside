# pwa/src/components/task/DeferMenu.tsx

**`DeferMenu`** — Modal dialog for deferring one task, opened by `TasksView` from the `d` key, the details' Defer button, or a card dropped on Deferred. Offers Tomorrow, Next week, 2 weeks, Someday and a date picker. It builds the `IsoDateTime` itself, so `onChoose` receives a typed `DeferInput` (`domain/taskMutations`) that needs no more parsing. Escape or a click outside calls `onCancel`.

## See Also

- [[task-layouts]] — where the dialog fits
- [[actions]] — `deferTaskAction` accepts `DeferInput` directly
- [[taskMutations]] — `DeferInput` definition
