// Pure re-export shim (ADR-0035): the message dictionary relocated alongside the fake to
// src/bounded-contexts/authoring/testing/ — FIT-11's leak scan and every existing importer keep this import specifier.
export {
  CONTRACT_FAKE_PREFIX,
  ALREADY_EXISTS,
  DECLARE_CONFLICT_OVERWRITE,
  NOT_FOUND,
  EXCEEDS_SIZE_CAP,
  ROUND_TRIP_FIDELITY_CHECK,
  JSON_SERIALIZATION,
  CLOSES_OVERWRITE_CYCLE,
  MOVE_DESTINATION_SOURCE,
  OPTIONS_NOT_AN_OBJECT,
  RENDER_FAILED,
} from "../../src/bounded-contexts/authoring/testing/rejection-messages.ts";
