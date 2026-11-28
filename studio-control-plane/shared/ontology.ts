/** Closed, read-only ontology vocabulary. These names do not replace stored IDs. */
export const ontologyTypeNames = [
  "Project",
  "Deliverable",
  "Assignment",
  "StudioPerson",
  "TimeOffRequest",
  "AgreementCoverage",
  "Review",
  "Source",
] as const;
export type OntologyTypeName = (typeof ontologyTypeNames)[number];
export type OntologyPrimitive = string | number | boolean;
export type OntologyValue = OntologyPrimitive | OntologyPrimitive[] | null;
export interface ObjectRef {
  studioId: string;
  type: OntologyTypeName;
  id: string;
}
export interface OntologyRecord {
  ref: ObjectRef;
  properties: Record<string, OntologyValue>;
}
export type OntologyPropertyKind = "string" | "number" | "boolean" | "string[]";
export interface OntologyPropertyDefinition {
  name: string;
  kind: OntologyPropertyKind;
  nullable: boolean;
  description: string;
  financeOnly?: boolean;
}
export interface OntologyLinkDefinition {
  name: string;
  targetType: OntologyTypeName;
  sourceProperty: string;
  targetProperty: string;
  cardinality: "one" | "many";
  inverse: string;
  description: string;
  financeOnly?: boolean;
}
export interface OntologyTypeDefinition {
  name: OntologyTypeName;
  description: string;
  properties: OntologyPropertyDefinition[];
  links: OntologyLinkDefinition[];
  interfaces: string[];
  financeOnly?: boolean;
  employeesOnly?: boolean;
}
