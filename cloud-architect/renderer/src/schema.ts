import { z } from "zod";

export type Provider = "azure" | "aws" | "gcp" | "onprem" | "generic";

export interface DiagramNode {
  id: string;
  label: string;
  icon: string;
  note?: string;
}

export interface DiagramGroup {
  id: string;
  label: string;
  provider: Provider;
  kind: string;
  children: string[];
  note?: string;
}

export interface DiagramEdge {
  id: string;
  from: string;
  to: string;
  label?: string;
  style?: "solid" | "dashed";
}

export interface Diagram {
  schemaVersion: 1;
  title: string;
  summary: string;
  requirements: string[];
  useCases: string[];
  nodes: DiagramNode[];
  groups: DiagramGroup[];
  edges: DiagramEdge[];
  assumptions: string[];
  risks: string[];
  openQuestions: string[];
  securityNotes: string[];
  costNotes: string[];
}

const NodeSchema = z.object({
  id: z.string().min(1),
  label: z.string(),
  icon: z.string(),
  note: z.string().optional(),
});

const GroupSchema = z.object({
  id: z.string().min(1),
  label: z.string(),
  provider: z.enum(["azure", "aws", "gcp", "onprem", "generic"]),
  kind: z.string(),
  children: z.array(z.string()),
  note: z.string().optional(),
});

const EdgeSchema = z.object({
  id: z.string().min(1),
  from: z.string(),
  to: z.string(),
  label: z.string().optional(),
  style: z.enum(["solid", "dashed"]).optional(),
});

export const DiagramSchema = z.object({
  schemaVersion: z.literal(1),
  title: z.string(),
  summary: z.string(),
  requirements: z.array(z.string()),
  useCases: z.array(z.string()),
  nodes: z.array(NodeSchema),
  groups: z.array(GroupSchema),
  edges: z.array(EdgeSchema),
  assumptions: z.array(z.string()),
  risks: z.array(z.string()),
  openQuestions: z.array(z.string()),
  securityNotes: z.array(z.string()).default([]),
  costNotes: z.array(z.string()).default([]),
}) as unknown as z.ZodType<Diagram, z.ZodTypeDef, unknown>;
