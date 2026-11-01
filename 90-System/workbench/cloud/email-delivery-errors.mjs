// Only a trusted adapter can establish a request was never sent. All other
// failures have unknown outcome and must not be automatically retried.
export class EmailDefinitelyNotSent extends Error {}
