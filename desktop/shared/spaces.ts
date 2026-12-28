import { z } from 'zod';
import type { SpaceBlock, SpaceDef, SpaceTemplate } from './types';

const id = z.string().min(1).max(80);

const blockSchema: z.ZodType<SpaceBlock> = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('stats'),
    title: z.string().max(80).optional(),
    items: z.array(z.object({ id, label: z.string().max(80), value: z.string().max(80) })).max(12),
  }),
  z.object({
    type: z.literal('checklist'),
    title: z.string().max(80),
    items: z
      .array(
        z.object({
          id,
          label: z.string().max(200),
          done: z.boolean(),
          meta: z.string().max(120).optional(),
        }),
      )
      .max(80),
  }),
  z.object({
    type: z.literal('notes'),
    title: z.string().max(80),
    text: z.string().max(8000),
  }),
  z.object({
    type: z.literal('meter'),
    title: z.string().max(80),
    label: z.string().max(80),
    value: z.number().min(0).max(1_000_000),
    max: z.number().min(1).max(1_000_000),
  }),
  z.object({
    type: z.literal('list'),
    title: z.string().max(80),
    placeholder: z.string().max(80),
    items: z.array(z.object({ id, text: z.string().max(200) })).max(80),
  }),
  z.object({
    type: z.literal('habits'),
    title: z.string().max(80),
    habits: z
      .array(
        z.object({
          id,
          name: z.string().max(80),
          checks: z.array(z.boolean()).length(7),
        }),
      )
      .max(20),
  }),
  z.object({
    type: z.literal('savings'),
    title: z.string().max(80),
    goal: z.number().min(0).max(1_000_000_000),
    currency: z.string().min(1).max(8),
    entries: z.array(z.object({ id, label: z.string().max(80), amount: z.number() })).max(80),
  }),
  z.object({
    type: z.literal('schedule'),
    title: z.string().max(80),
    items: z
      .array(
        z.object({
          id,
          day: z.string().max(24),
          time: z.string().max(16),
          title: z.string().max(120),
        }),
      )
      .max(40),
  }),
]);

export const spaceDefSchema = z.object({
  version: z.literal(1),
  title: z.string().min(1).max(80),
  subtitle: z.string().max(200),
  blocks: z.array(blockSchema).max(30),
});

export const SPACE_TEMPLATES: SpaceTemplate[] = [
  {
    id: 'school-planner',
    name: 'School planner',
    description: 'Classes, times, and a short note for the week.',
  },
  {
    id: 'homework-tracker',
    name: 'Homework tracker',
    description: 'Assignments with due dates and a done checkbox.',
  },
  {
    id: 'goal-tracker',
    name: 'Goal tracker',
    description: 'A goal meter and the steps that move it forward.',
  },
  {
    id: 'savings-tracker',
    name: 'Savings tracker',
    description: 'A savings goal and the amounts you add.',
  },
  {
    id: 'habit-tracker',
    name: 'Habit tracker',
    description: 'Weekly checkboxes for habits you want to keep.',
  },
  {
    id: 'shopping-list',
    name: 'Shopping list',
    description: 'A simple list you can add to and check off.',
  },
  {
    id: 'project-manager',
    name: 'Project manager',
    description: 'Tasks, notes, and progress for a personal project.',
  },
  {
    id: 'travel-planner',
    name: 'Travel planner',
    description: 'A trip schedule, packing list, and notes.',
  },
];

function nid(prefix: string, n: number): string {
  return `${prefix}-${n}`;
}

export function templateSpace(templateId: string, title?: string): SpaceDef {
  const chosen = SPACE_TEMPLATES.find((item) => item.id === templateId);
  if (!chosen) {
    throw new Error(`Unknown space template: ${templateId}`);
  }
  const name = (title?.trim() || chosen.name).slice(0, 80);
  const base = { version: 1 as const, title: name, subtitle: chosen.description };
  switch (templateId) {
    case 'school-planner':
      return {
        ...base,
        blocks: [
          {
            type: 'schedule',
            title: 'This week',
            items: [
              { id: nid('sch', 1), day: 'Monday', time: '09:00', title: 'Mathematics' },
              { id: nid('sch', 2), day: 'Tuesday', time: '11:00', title: 'Science' },
              { id: nid('sch', 3), day: 'Wednesday', time: '10:00', title: 'Language' },
            ],
          },
          { type: 'notes', title: 'Notes', text: 'Add reminders for tests and projects.' },
        ],
      };
    case 'homework-tracker':
      return {
        ...base,
        blocks: [
          {
            type: 'checklist',
            title: 'Assignments',
            items: [
              { id: nid('hw', 1), label: 'Math worksheet', done: false, meta: 'Due Friday' },
              { id: nid('hw', 2), label: 'Reading chapter 3', done: false, meta: 'Due Monday' },
            ],
          },
          {
            type: 'meter',
            title: 'Progress',
            label: 'Assignments finished',
            value: 0,
            max: 2,
          },
        ],
      };
    case 'goal-tracker':
      return {
        ...base,
        blocks: [
          { type: 'meter', title: 'Goal', label: 'Progress', value: 1, max: 5 },
          {
            type: 'checklist',
            title: 'Steps',
            items: [
              { id: nid('goal', 1), label: 'Define the goal', done: true },
              { id: nid('goal', 2), label: 'Take the first step', done: false },
            ],
          },
        ],
      };
    case 'savings-tracker':
      return {
        ...base,
        blocks: [
          {
            type: 'savings',
            title: 'Savings',
            goal: 100,
            currency: 'EUR',
            entries: [{ id: nid('save', 1), label: 'Starting amount', amount: 0 }],
          },
        ],
      };
    case 'habit-tracker':
      return {
        ...base,
        blocks: [
          {
            type: 'habits',
            title: 'This week',
            habits: [
              { id: nid('habit', 1), name: 'Read', checks: [false, false, false, false, false, false, false] },
              { id: nid('habit', 2), name: 'Walk', checks: [false, false, false, false, false, false, false] },
            ],
          },
        ],
      };
    case 'shopping-list':
      return {
        ...base,
        blocks: [
          {
            type: 'checklist',
            title: 'To buy',
            items: [
              { id: nid('shop', 1), label: 'Milk', done: false },
              { id: nid('shop', 2), label: 'Bread', done: false },
            ],
          },
          { type: 'list', title: 'Later', placeholder: 'Add an item', items: [] },
        ],
      };
    case 'project-manager':
      return {
        ...base,
        blocks: [
          {
            type: 'stats',
            items: [
              { id: nid('stat', 1), label: 'Open', value: '2' },
              { id: nid('stat', 2), label: 'Done', value: '0' },
            ],
          },
          {
            type: 'checklist',
            title: 'Tasks',
            items: [
              { id: nid('proj', 1), label: 'Outline the project', done: false },
              { id: nid('proj', 2), label: 'Build the first version', done: false },
            ],
          },
          { type: 'notes', title: 'Notes', text: '' },
        ],
      };
    case 'travel-planner':
      return {
        ...base,
        blocks: [
          {
            type: 'schedule',
            title: 'Itinerary',
            items: [{ id: nid('trip', 1), day: 'Day 1', time: '10:00', title: 'Arrive and check in' }],
          },
          {
            type: 'checklist',
            title: 'Packing',
            items: [
              { id: nid('pack', 1), label: 'Passport or ID', done: false },
              { id: nid('pack', 2), label: 'Charger', done: false },
            ],
          },
          { type: 'notes', title: 'Notes', text: '' },
        ],
      };
    default:
      throw new Error(`Unknown space template: ${templateId}`);
  }
}

export function parseSpaceDef(value: unknown): SpaceDef {
  return spaceDefSchema.parse(value);
}

export function matchTemplate(text: string): string | null {
  const lower = text.toLowerCase();
  const rules: Array<[string, RegExp]> = [
    ['shopping-list', /shopping|spesa|grocery|lista della spesa/],
    ['homework-tracker', /homework|compiti/],
    ['habit-tracker', /habit|abitudin/],
    ['savings-tracker', /saving|risparm/],
    ['school-planner', /school planner|piano scolastico|orario scolastico|school/],
    ['goal-tracker', /goal tracker|obiettiv|goal/],
    ['travel-planner', /travel|viagg/],
    ['project-manager', /project|progetto/],
  ];
  for (const [idValue, pattern] of rules) {
    if (pattern.test(lower)) return idValue;
  }
  return null;
}
