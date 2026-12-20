const MAX_HISTORY = 100;

export interface UndoStackSnapshot<T> {
  history: T[];
  pointer: number;
  basePointer: number | null;
}

export class UndoStack<T> {
  private history: T[];
  private pointer: number;
  private basePointer: number | null;

  constructor(initial: T) {
    this.history = [initial];
    this.pointer = 0;
    this.basePointer = 0;
  }

  current(): T {
    return this.history[this.pointer] as T;
  }

  push(state: T): void {
    // 保存した位置より前へ戻ってから別の編集を積むと、保存した項目は切り捨てられる。その時は、
    // 保存した位置を「無い」にする（同じ番号に別の内容が入っても、保存済みと読まない）
    if (this.basePointer !== null && this.basePointer > this.pointer) this.basePointer = null;
    this.history = this.history.slice(0, this.pointer + 1);
    this.history.push(state);

    if (this.history.length > MAX_HISTORY + 1) {
      const dropped = this.history.length - (MAX_HISTORY + 1);
      this.history = this.history.slice(dropped);
      this.basePointer =
        this.basePointer === null || this.basePointer < dropped
          ? null
          : this.basePointer - dropped;
    }

    this.pointer = this.history.length - 1;
  }

  canUndo(): boolean {
    return this.pointer > 0;
  }

  canRedo(): boolean {
    return this.pointer < this.history.length - 1;
  }

  undo(): void {
    if (this.canUndo()) this.pointer--;
  }

  redo(): void {
    if (this.canRedo()) this.pointer++;
  }

  isDirty(): boolean {
    return this.basePointer === null || this.pointer !== this.basePointer;
  }

  save(): void {
    this.basePointer = this.pointer;
  }

  markDirty(): void {
    this.basePointer = null;
  }

  snapshot(): UndoStackSnapshot<T> {
    return {
      history: this.history.slice(),
      pointer: this.pointer,
      basePointer: this.basePointer,
    };
  }

  static fromSnapshot<T>(snapshot: UndoStackSnapshot<T>): UndoStack<T> {
    const stack = new UndoStack<T>(snapshot.history[0] as T);
    stack.history = snapshot.history.slice();
    stack.pointer = snapshot.pointer;
    stack.basePointer = snapshot.basePointer;
    return stack;
  }
}
