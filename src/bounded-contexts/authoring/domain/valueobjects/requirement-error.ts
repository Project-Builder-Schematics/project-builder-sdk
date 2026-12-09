/**
 * A-169: a factory asked a dialect for a capability its schematic never declared in `requires`.
 * The refusal concerns that call only, so catching it leaves the Session usable.
 *
 * @example
 * try {
 *   await ts.find("src/a.ts").types();
 * } catch (error) {
 *   if (!(error instanceof RequirementNotDeclaredError)) throw error;
 * }
 */
export class RequirementNotDeclaredError extends Error {
  readonly dialect: string;
  readonly capability: string;

  constructor(dialect: string, capability: string, schematic?: string) {
    const who = schematic === undefined ? "this schematic" : `the schematic "${schematic}"`;
    super(
      `${who} did not declare the requirement "${capability}" of the dialect "${dialect}" — ` +
        `add { "${dialect}": ["${capability}"] } to the "requires" of its entry in the Collection definition`
    );
    this.name = "RequirementNotDeclaredError";
    this.dialect = dialect;
    this.capability = capability;
  }
}
