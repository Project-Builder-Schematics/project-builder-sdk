import type { SourceFile } from "ts-morph";
import { listElements, placeOf, type PlacedValue } from "../typescript/queries.ts";

export type ModuleEntry = {
  className: string;
  line: number;
  column: number;
  providers: PlacedValue[];
  controllers: PlacedValue[];
  imports: PlacedValue[];
  exports: PlacedValue[];
};

/** The metadata lists of every top-level `@Module` class, which may be none or several (A-145). */
export function getModules(ast: SourceFile): ModuleEntry[] {
  return ast.getClasses().flatMap((cls) => {
    const decorator = cls.getDecorator("Module");
    const name = cls.getNameNode();
    if (decorator === undefined || name === undefined) return [];
    const metadata = decorator.getArguments()[0];
    return [
      {
        className: name.getText(),
        ...placeOf(name),
        providers: listElements(metadata, "providers"),
        controllers: listElements(metadata, "controllers"),
        imports: listElements(metadata, "imports"),
        exports: listElements(metadata, "exports"),
      },
    ];
  });
}
