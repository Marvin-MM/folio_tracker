import {
  createChange,
  createRovingFocus,
  createSelection,
  definePrimitive,
  type ChangeDetails,
} from "@ui-sdk/core";

export const HABIT_PICKER_STATUSES = [
  "done",
  "missed",
  "skipped",
  "remind_later",
] as const;

export type HabitPickerStatus = (typeof HABIT_PICKER_STATUSES)[number];

export const HABIT_PICKER_ITEMS: ReadonlyArray<{
  value: HabitPickerStatus;
  label: string;
}> = [
  { value: "done", label: "Done" },
  { value: "missed", label: "Missed" },
  { value: "skipped", label: "Skipped" },
  { value: "remind_later", label: "Remind later" },
];

export type HabitStatusChangeReason =
  | "item-press"
  | "list-navigation"
  | "imperative";

export interface HabitStatusPickerOptions {
  value?: HabitPickerStatus | null;
  defaultValue?: HabitPickerStatus | null;
  disabled?: boolean;
  onValueChange?: (
    value: HabitPickerStatus | null,
    details: ChangeDetails<HabitStatusChangeReason>
  ) => void;
}

function isValidHabitPickerStatus(value: unknown): value is HabitPickerStatus {
  return (
    typeof value === "string" &&
    (HABIT_PICKER_STATUSES as readonly string[]).includes(value)
  );
}

export const habitStatusPicker = definePrimitive({
  name: "habit-status-picker",
  options: {
    value: "value",
    defaultValue: "value",
    disabled: "boolean",
    onValueChange: "callback",
  },
  controlled: ["value"],
  state: (options: HabitStatusPickerOptions) => {
    const initial = options.value ?? options.defaultValue ?? null;
    return {
      value: initial as HabitPickerStatus | null,
      selected: initial ? [initial] : ([] as string[]),
      focused: null as string | null,
      disabled: options.disabled ?? false,
    };
  },
  sync: (options: HabitStatusPickerOptions) => ({
    ...(options.value !== undefined
      ? {
          value: options.value,
          selected: options.value ? [options.value] : [],
        }
      : {}),
    ...(options.disabled !== undefined ? { disabled: options.disabled } : {}),
  }),
  api: (context) => {
    const change = createChange(context);
    const roving = createRovingFocus(context, {
      slot: "option",
      key: "focused",
      remember: false,
      preferred: (item) => item.key === context.store.get().value,
      claims: (state, item) =>
        state.value
          ? item.key === state.value
          : item.key === HABIT_PICKER_STATUSES[0],
      orientation: () => "both",
      loop: () => true,
      disabled: () => context.store.get().disabled,
    });

    const selection = createSelection(context, {
      key: "selected",
      set: (nextKeys, details) => {
        const nextKey = nextKeys[0] ?? null;
        const nextValue = isValidHabitPickerStatus(nextKey) ? nextKey : null;
        const accepted = change("value", nextValue, {
          reason: details.reason as HabitStatusChangeReason,
          event: details.event,
        });
        if (accepted) {
          context.store.set({ selected: nextValue ? [nextValue] : [] });
        }
        return accepted;
      },
      order: () => roving.items().map((item) => item.key),
    });

    function setValue(next: HabitPickerStatus, event?: Event): void {
      if (context.store.get().disabled) {
        return;
      }
      if (!isValidHabitPickerStatus(next)) {
        throw new Error(
          `Invalid habit status "${String(next)}". Expected one of: ${HABIT_PICKER_STATUSES.join(", ")}.`
        );
      }
      selection.choose(next, {
        reason: event ? "item-press" : "imperative",
        event,
      });
    }

    return {
      roving,
      selection,
      setValue,
      keydown(event: KeyboardEvent, el: HTMLElement, key: string) {
        if (context.store.get().disabled) return;

        if (event.key === " " || event.key === "Enter") {
          event.preventDefault();
          if (isValidHabitPickerStatus(key)) {
            selection.choose(key, { reason: "item-press", event });
          }
          return;
        }

        const moved = roving.keydown(event, el);
        if (moved && isValidHabitPickerStatus(moved.key)) {
          selection.choose(moved.key, { reason: "list-navigation", event });
        }
      },
    };
  },
  slots: (slot) => ({
    root: slot({
      role: "radiogroup",
      keys: {
        none: "Radio option parts handle Arrow, Home, End, Space, and Enter keys.",
      },
      attrs: (state) => ({
        "aria-disabled": state.disabled ? "true" : undefined,
        "data-disabled": state.disabled ? "" : undefined,
      }),
    }),
    option: slot<{ value: HabitPickerStatus }>({
      props: { value: "string" },
      role: "radio",
      focus: "roving",
      attrs: (state, part) => {
        const checked = state.value === part.key;
        return {
          type: "button",
          "aria-checked": String(checked),
          "aria-disabled": state.disabled ? "true" : undefined,
          tabindex: part.api.roving.tabIndex(state, part),
          "data-checked": checked ? "" : undefined,
          "data-unchecked": checked ? undefined : "",
          "data-status": part.key,
          "data-disabled": state.disabled ? "" : undefined,
        };
      },
      press: ({ api, key }, event) => {
        if (isValidHabitPickerStatus(key)) {
          api.setValue(key, event);
        }
      },
      on: {
        keydown: (event, { el, api, key }) => {
          if (el) {
            api.keydown(event, el, key);
          }
        },
      },
      bind: (el, part) => part.api.roving.bind(el, part),
    }),
  }),
  agent: {
    actions: ["setValue"],
    closed: true,
    items: () => HABIT_PICKER_ITEMS,
  },
});
