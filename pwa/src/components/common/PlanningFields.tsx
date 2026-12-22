import { useId, type KeyboardEvent } from 'react';
import { compareTags, tagTitleKey } from '@shared/tags';
import { useAppState } from '../../hooks/useAppState';
import {
  addDraft, PRIORITY_CHOICES, PRIORITY_LABELS, type PickedTags, type PlanningErrors, type PlanningInput,
} from '../../domain/planning';
import type { Priority } from '@shared/parse';

interface Props {
  /** Starts each field's id, so labels stay unique when two forms are on the page. */
  idPrefix: string;
  value: PlanningInput;
  errors: PlanningErrors;
  disabled?: boolean;
  onChange: (value: PlanningInput) => void;
}

/** Priority, estimate and tags, for the task and routine forms. */
export function PlanningFields({ idPrefix, value, errors, disabled = false, onChange }: Props) {
  const id = (field: string) => `${idPrefix}-${field}`;
  return (
    <>
      <div className="planning-pair">
        <div>
          <label htmlFor={id('priority')}>Priority</label>
          <select id={id('priority')} value={value.priority} disabled={disabled} onChange={e => onChange({ ...value, priority: e.target.value as Priority })}>
            {PRIORITY_CHOICES.map(priority => <option key={priority} value={priority}>{PRIORITY_LABELS[priority]}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor={id('estimate')}>Estimate</label>
          <input id={id('estimate')} type="text" placeholder="45m, 2h, 1h 30m" value={value.estimate} disabled={disabled}
            aria-invalid={errors.estimate ? true : undefined} aria-describedby={errors.estimate ? id('estimate-error') : undefined}
            onChange={e => onChange({ ...value, estimate: e.target.value })} />
        </div>
      </div>
      {errors.estimate && <span id={id('estimate-error')} className="field-error" role="alert">{errors.estimate}</span>}
      <TagPicker inputId={id('tags')} picked={value.tags} error={errors.tags} disabled={disabled} onChange={tags => onChange({ ...value, tags })} />
    </>
  );
}

const SUGGESTIONS = 12;

/** Picked tags, then a box to find or make another. What is typed there counts when the form is saved. */
function TagPicker({ inputId, picked, error, disabled, onChange }: {
  inputId: string;
  picked: PickedTags;
  error: string | undefined;
  disabled: boolean;
  onChange: (picked: PickedTags) => void;
}) {
  const { state: { tags } } = useAppState();
  const errorId = useId();
  const typed = tagTitleKey(picked.draft.trim().replace(/^@/, ''));
  const chosen = tags.filter(tag => picked.ids.includes(tag.id)).sort(compareTags);
  const matching = tags.filter(tag => !picked.ids.includes(tag.id) && tagTitleKey(tag.title).includes(typed)).sort(compareTags);
  const added = addDraft(picked, tags);

  function add() {
    if (added.ok) onChange(added.value);
  }

  function onKeyDown(event: KeyboardEvent) {
    if ((event.key !== 'Enter' && event.key !== ',') || event.nativeEvent.isComposing) return;
    event.preventDefault();
    add();
  }

  return (
    <>
      <label htmlFor={inputId}>Tags</label>
      {chosen.length + picked.newTitles.length > 0 && (
        <div className="tag-picks">
          {chosen.map(tag => (
            <button key={tag.id} type="button" className="tag-pick on" disabled={disabled} aria-label={`Remove tag ${tag.title}`}
              onClick={() => onChange({ ...picked, ids: picked.ids.filter(id => id !== tag.id) })}>
              @{tag.title}<span aria-hidden="true">×</span>
            </button>
          ))}
          {picked.newTitles.map(title => (
            <button key={title} type="button" className="tag-pick on" disabled={disabled} aria-label={`Remove new tag ${title}`}
              onClick={() => onChange({ ...picked, newTitles: picked.newTitles.filter(other => other !== title) })}>
              @{title} (new)<span aria-hidden="true">×</span>
            </button>
          ))}
        </div>
      )}
      {!disabled && (
        <>
          <input id={inputId} type="text" placeholder="Find or make a tag" autoComplete="off" value={picked.draft}
            aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined}
            onChange={e => onChange({ ...picked, draft: e.target.value })} onKeyDown={onKeyDown} />
          <div className="tag-picks">
            {matching.slice(0, SUGGESTIONS).map(tag => (
              <button key={tag.id} type="button" className="tag-pick" aria-label={`Add tag ${tag.title}`}
                onClick={() => {
                  const next = addDraft({ ...picked, draft: tag.title }, tags);
                  if (next.ok) onChange(next.value);
                }}>
                @{tag.title}
              </button>
            ))}
            {added.ok && added.value.newTitles.length > picked.newTitles.length && (
              <button type="button" className="tag-pick" onClick={add}>Make “{added.value.newTitles.at(-1)}”</button>
            )}
          </div>
        </>
      )}
      {error && <span id={errorId} className="field-error" role="alert">{error}</span>}
    </>
  );
}
