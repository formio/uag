import { Collection, ObjectId } from 'mongodb';
import { MongoRecordStore } from '@formio/appserver';
import type { ActingFor } from './identity';
import { LEASE_MS, MAX_ATTEMPTS, RENEW_MS } from './formflow';
import type { CoreNewTaskRun, CoreTaskRunRecord, CoreTaskRunStore, TaskRunStatus } from './formflow';

/**
 * Run task records in the UAG's database (`uag-taskruns`): one per run, for
 * audit (Action Logs), and, for runs that act with an agent role, the queue
 * that lets a run survive a restart and be taken by one replica at a time.
 * A record never holds a token.
 *
 * The store is Agentic Formflow's (`useDatabase`); the UAG gives it the
 * collection, as a record store (`runRecords`).
 */

export type { TaskRunStatus };
export type TaskRunRecord = CoreTaskRunRecord<ObjectId> & { actingFor: ActingFor };
export type NewTaskRun = CoreNewTaskRun<ObjectId> & { actingFor: ActingFor };
export type TaskRunStore = CoreTaskRunStore<ObjectId>;

export { LEASE_MS, MAX_ATTEMPTS, RENEW_MS };

/** The UAG's run records collection, as the record store Agentic Formflow keeps runs in. */
export function runRecords(collection: Collection<any>): MongoRecordStore<TaskRunRecord> {
    return new MongoRecordStore<TaskRunRecord>(collection);
}
