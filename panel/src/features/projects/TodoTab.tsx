interface Props {
  projectName: string;
}

/** The project's Todo tab. A placeholder until the list lands (todo-tab Task 6). */
export function TodoTab({ projectName }: Props) {
  return <div data-testid="todo-tab" data-project={projectName} />;
}
