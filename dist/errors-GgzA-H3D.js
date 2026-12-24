// errors.ts
/** What a caught value says, whatever was thrown. */
/** Whether an error is the system error `code`, such as `ENOENT`. */
function hasCode(error, code) {
	return error instanceof Error && "code" in error && error.code === code;
}
function messageOf(error) {
	return error instanceof Error ? error.message : String(error);
}
export { messageOf as n, hasCode as t };
