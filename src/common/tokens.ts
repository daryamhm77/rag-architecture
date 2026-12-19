/** Which process this is (monolith, queue, microservice, worker, retrieval). */
export const PROCESS_ROLE = Symbol('PROCESS_ROLE');
/** Which of the three compared architectures this process belongs to. */
export const ARCH = Symbol('ARCH');
/** Vector collection/table this process reads and writes. */
export const COLLECTION = Symbol('COLLECTION');
