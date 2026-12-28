/**
 * Bounded per-stroke Undo/Redo history stack decoupled from rendering.
 * Committing one snapshot per completed drag stroke or build action keeps
 * experimentation safe without auto-saving over user slots.
 */
export class UndoStack<T> {
  private readonly maxDepth: number;
  private readonly past: T[] = [];
  private readonly future: T[] = [];

  constructor(maxDepth = 30) {
    this.maxDepth = Math.max(2, maxDepth);
  }

  public push(stateBeforeAction: T): void {
    this.past.push(stateBeforeAction);
    if (this.past.length > this.maxDepth) {
      this.past.shift();
    }
    this.future.length = 0;
  }

  public undo(currentState: T): T | null {
    const prev = this.past.pop();
    if (prev === undefined) return null;
    this.future.push(currentState);
    if (this.future.length > this.maxDepth) {
      this.future.shift();
    }
    return prev;
  }

  public redo(currentState: T): T | null {
    const next = this.future.pop();
    if (next === undefined) return null;
    this.past.push(currentState);
    if (this.past.length > this.maxDepth) {
      this.past.shift();
    }
    return next;
  }

  public get canUndo(): boolean {
    return this.past.length > 0;
  }

  public get canRedo(): boolean {
    return this.future.length > 0;
  }

  public get undoDepth(): number {
    return this.past.length;
  }

  public get redoDepth(): number {
    return this.future.length;
  }

  public clear(): void {
    this.past.length = 0;
    this.future.length = 0;
  }
}
