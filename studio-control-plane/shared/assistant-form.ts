export type FormValue =
  | null
  | boolean
  | number
  | string
  | FormValue[]
  | { [key: string]: FormValue };
export type FormControl =
  | "input"
  | "textarea"
  | "select"
  | "radio"
  | "number"
  | "checkbox"
  | "date"
  | "datetime"
  | "group"
  | "list"
  | "dictionary"
  | "variant"
  | "value";
export interface FormOption {
  value: string | number | boolean | null;
  label: string;
  projectId?: string | null;
  clientId?: string | null;
}
export interface FormField {
  key: string;
  path: string;
  label: string;
  kind:
    | "string"
    | "number"
    | "boolean"
    | "object"
    | "array"
    | "record"
    | "union"
    | "value";
  required: boolean;
  nullable: boolean;
  control: FormControl;
  group: "primary" | "details";
  description?: string;
  defaultValue?: FormValue;
  constant?: FormValue;
  min?: number;
  max?: number;
  minLength?: number;
  maxLength?: number;
  integer?: boolean;
  money?: boolean;
  currency?: string;
  emptyAllowed?: boolean;
  keyOptions?: string;
  options?: FormOption[];
  optionSet?: string;
  fields?: FormField[];
  item?: FormField;
  variants?: { label: string; field: FormField }[];
}
export interface AssistantForm {
  timezone: string;
  action: string;
  title: string;
  summary: string;
  fields: FormField[];
  optionSets: Record<string, FormOption[]>;
  values: Record<string, FormValue>;
  expectedRevision: number;
  valid: boolean;
  error?: string;
  current?: { label: string; value: string }[];
  review: { label: string; value: string }[];
  mode: "form" | "review";
  selection: { source: "jev" | "fallback"; confidence: number | null };
}

/** Refresh record data without replacing controls the person is already using. Validation always comes from the new schema. */
export function preserveFormPresentation(
  previous: AssistantForm,
  next: AssistantForm,
): AssistantForm {
  const choices = new Map<string, FormField>();
  const walk = (fields: FormField[], run: (field: FormField) => void) => {
    for (const field of fields) {
      run(field);
      if (field.fields) walk(field.fields, run);
      if (field.item) walk([field.item], run);
      if (field.variants)
        walk(
          field.variants.map((row) => row.field),
          run,
        );
    }
  };
  walk(previous.fields, (field) =>
    choices.set(`${field.path}:${field.kind}`, field),
  );
  const result = structuredClone(next);
  walk(result.fields, (field) => {
    const earlier = choices.get(`${field.path}:${field.kind}`);
    if (!earlier) return;
    if (
      (["input", "textarea"].includes(field.control) &&
        ["input", "textarea"].includes(earlier.control)) ||
      (["select", "radio"].includes(field.control) &&
        ["select", "radio"].includes(earlier.control) &&
        field.optionSet === earlier.optionSet)
    )
      field.control = earlier.control;
    field.group = earlier.group;
  });
  result.selection = previous.selection;
  return result;
}
