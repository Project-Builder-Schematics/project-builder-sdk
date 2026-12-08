import type { CsharpDocument } from "../csharp/ast.ts";
import { argumentsOf, calleeOf, placeOf, withValues, type ReadValue } from "../csharp/queries.ts";

export type ServiceEntry = {
  lifetime: "Singleton" | "Scoped" | "Transient";
  service?: string;
  implementation?: string;
  args: ReadValue[];
  line: number;
  column: number;
};

const REGISTRATION = /(?:^|[.?])Add(Singleton|Scoped|Transient)$/;

/** Every invocation of `AddSingleton`, `AddScoped` or `AddTransient`, whatever its receiver (A-154). */
export function getServices(ast: CsharpDocument): ServiceEntry[] {
  return withValues(ast, (root, read) =>
    root.descendantsOfType("invocation_expression").flatMap((node) => {
      const { callee, typeArguments } = calleeOf(node!);
      const lifetime = REGISTRATION.exec(callee)?.[1] as ServiceEntry["lifetime"] | undefined;
      if (lifetime === undefined) return [];
      return [
        {
          lifetime,
          ...(typeArguments.length > 0 && { service: typeArguments[0], implementation: typeArguments[1] ?? typeArguments[0] }),
          args: argumentsOf(node!, read),
          ...placeOf(node!),
        },
      ];
    })
  );
}
