import * as fs from 'fs';
import { parser } from 'stream-json';
import { Writable } from 'stream';
import { MongoClient, ObjectId, Collection, Db } from 'mongodb';

// Add a note about the dependency: stream-json is used here, but package.json lists jsonstream.
// To run this, you'll need: npm install stream-json @types/stream-json

interface JsonStreamProcessorOptions {
  mongoUrl: string;
  centralLogDbName?: string;
  metadataCollectionName?: string;
  BATCH_SIZE?: number;
  indexes?: { [key: string]: 1 | -1 | 'text' };
  logLevel?: 'silent' | 'error' | 'warn' | 'info' | 'debug';
}

interface StackItem {
  type: 'object' | 'array';
  data: any;
  key: string | null;
}

// The token type is based on the usage in the code.
// A more accurate type definition might be available from @types/stream-json.
interface JsonToken {
    name: 'startObject' | 'endObject' | 'startArray' | 'endArray' | 'keyValue' | 'stringValue' | 'numberValue' | 'trueValue' | 'falseValue' | 'nullValue';
    value?: any;
}

// Custom error class for invalid JSON content
export class InvalidJsonError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidJsonError';
  }
}

/**
 * Interface for the result of the processFile method.
 */
export interface ProcessFileResult {
  databaseName: string;
  collections: { [key: string]: string }; // Collection names created during the import
  importSessionId: string;
  indexesCreated: { [collectionName: string]: { [fieldName: string]: 1 | -1 | 'text' } }; // Indexes actually created
}

export class JsonStreamProcessor {
  private readonly mongoUrl: string;
  private readonly centralLogDbName: string;
  private readonly metadataCollectionName: string;
  private readonly BATCH_SIZE: number;
  private readonly indexes: { [key: string]: 1 | -1 | 'text' };
  private mainClient: MongoClient | null = null;
  private readonly logLevel: 'silent' | 'error' | 'warn' | 'info' | 'debug';
  private collectionIndexesToCreate: Map<string, { [key: string]: 1 | -1 | 'text' }> = new Map();

  /**
   * Initializes the processor with configuration options.
   * @param {JsonStreamProcessorOptions} options - Configuration for the processor.
   */
  constructor(options: JsonStreamProcessorOptions) {
    this.mongoUrl = options.mongoUrl;
    this.centralLogDbName = options.centralLogDbName || 'dynamic_json_imports';
    this.metadataCollectionName = options.metadataCollectionName || '_reportMetadata';
    this.BATCH_SIZE = options.BATCH_SIZE || 10000;
    this.indexes = options.indexes || {}; // Store the index definitions
    this.logLevel = options.logLevel || 'info'; // Default log level

    // Define log levels for internal use
    const levels = {
      'silent': 0,
      'error': 1,
      'warn': 2,
      'info': 3,
      'debug': 4
    };
    const currentLevel = levels[this.logLevel];

    this.log = {
      error: (...args: any[]) => {
        if (currentLevel >= levels.error) console.error(...args);
      },
      warn: (...args: any[]) => {
        if (currentLevel >= levels.warn) console.warn(...args);
      },
      info: (...args: any[]) => {
        if (currentLevel >= levels.info) console.info(...args);
      },
      debug: (...args: any[]) => {
        if (currentLevel >= levels.debug) console.debug(...args);
      }
    };
  }

  private log: {
    error: (...args: any[]) => void;
    warn: (...args: any[]) => void;
    info: (...args: any[]) => void;
    debug: (...args: any[]) => void;
  };

  /**
   * Helper function for batch inserting documents into a collection.
   * @private
   */
  private async _insertDocuments(collection: Collection, docs: any[]) {
    if (!collection || docs.length === 0) return;
    try {
      await collection.insertMany(docs, { ordered: false });
    } catch (error: any) {
      if (error.code === 11000) {
        this.log.warn(`[WARN] Duplicate key error during batch insert into ${collection.collectionName}. Some documents were likely duplicates and were skipped.`);
      } else {
        this.log.error(`[ERROR] Error inserting documents into ${collection.collectionName}:`, error);
        throw error;
      }
    }
  }

  /**
   * Updates the single metadata document within a session's database.
   * @private
   */
  private async _updateSessionMetadata(collection: Collection, dataToSet: Record<string, any>) {
    if (!collection) return;
    try {
      await collection.updateOne(
        { _id: 'metadata' as any }, // Cast to any to satisfy TypeScript's strict ObjectId type checking
        { $set: dataToSet },
        { upsert: true } // Create it if it doesn't exist on the first call.
      );
    } catch (error) {
      this.log.error(`[ERROR] Failed to update session metadata:`, error);
    }
  }

  /**
   * Creates user-defined indexes on a given collection.
   * @private
   * @param {Collection} collection - The MongoDB collection object.
   */
  private async _createIndexes(collection: Collection, indexesToApply?: { [key: string]: 1 | -1 | 'text' }) {
    if (!collection) {
      this.log.debug(`[DEBUG] Skipping index creation as collection is null.`);
      return;
    }

    // Only proceed if a specific set of indexes is provided AND it's not empty.
    if (!indexesToApply || Object.keys(indexesToApply).length === 0) {
      this.log.debug(`[DEBUG] Skipping index creation for collection '${collection.collectionName}' as no relevant indexes were identified.`);
      return;
    }

    const indexes = indexesToApply;

    this.log.info(`[INFO] Creating indexes for collection '${collection.collectionName}'...`);
    for (const [field, type] of Object.entries(indexes)) {
      try {
        await collection.createIndex({ [field]: type });
        this.log.info(`  - Index created on field '${field}' with type '${type}'.`);
      } catch (error) {
        this.log.error(`[ERROR] Failed to create index on field '${field}' for collection '${collection.collectionName}':`, error);
      }
    }
  }


  /**
   * Processes a large JSON file by creating a new database for the import session.
   * It streams top-level arrays into collections within the new DB and writes other top-level
   * properties to a metadata collection, also within the new DB.
   * @param {string} filePath - The path to the JSON file to be processed.
   * @returns {Promise<ProcessFileResult>} An object containing the database name, created collections, import session ID, and a map of indexes created.
   */
  public async processFile(filePath: string): Promise<ProcessFileResult> {
    let sessionDb: Db;
    let centralLogCollection: Collection | null = null;
    let importSessionId: string | null = null;
    const createdCollectionsMap: { [key: string]: string } = {};
    const indexesCreated: { [collectionName: string]: { [fieldName: string]: 1 | -1 | 'text' } } = {};

    try {
      // --- 1. Connect to MongoDB and Initialize Central Log ---
      this.mainClient = new MongoClient(this.mongoUrl);
      await this.mainClient.connect();
      this.log.info(`Connected to MongoDB`);

      const centralLogDb = this.mainClient.db(this.centralLogDbName);
      centralLogCollection = centralLogDb.collection(this.metadataCollectionName);

      // Create an initial log entry for this import session
      const newLogEntry = await centralLogCollection.insertOne({
        status: 'in_progress',
        filePath: filePath,
        startedAt: new Date(),
      });
      importSessionId = newLogEntry.insertedId.toString();

      // --- 2. Create the New Database For This Session ---
      sessionDb = this.mainClient.db(importSessionId);
      const sessionMetadataCollection = sessionDb.collection(this.metadataCollectionName);
      this.log.info(`[INFO] Created new database for this session: '${importSessionId}'`);

      // --- 3. State Management For Streaming ---
      const stack: StackItem[] = [];
      let currentKey: string | null = null;
      const activeStreams: { [key: string]: { collection: Collection; buffer: any[]; total: number } } = {};

      this.log.info(`[INFO] Starting JSON stream processing for file: ${filePath}`);

      const fileStream = fs.createReadStream(filePath, { encoding: 'utf8' });
      const jsonParser = parser();

      // --- 4. Custom Writable Stream To Process JSON Tokens ---
      const tokenProcessor = new Writable({
        objectMode: true,
        // Use an arrow function to maintain the 'this' context of the class
        write: async (token: JsonToken, encoding, callback) => {
          switch (token.name) {
            case 'startObject': {
              const newObject = {};
              if (stack.length > 1) {
                const parent = stack[stack.length - 1];
                if (parent.type === 'array' && parent.data) {
                  parent.data.push(newObject);
                } else if (parent.type === 'object') {
                  parent.data[currentKey!] = newObject;
                }
              }
              stack.push({ type: 'object', data: newObject, key: currentKey });
              this.log.debug(`[DEBUG] startObject. Current stack depth: ${stack.length}, currentKey: ${currentKey}`);
              break;
            }

            case 'startArray': {
              let newArray: any[] | null;
              if (stack.length === 1 && currentKey) {
                const collectionName = currentKey;
                this.log.info(`[INFO] Found top-level array '${currentKey}'. Streaming to db '${importSessionId}', collection: '${collectionName}'`);
                createdCollectionsMap[collectionName] = collectionName;
                activeStreams[collectionName] = {
                  collection: sessionDb.collection(collectionName),
                  buffer: [],
                  total: 0
                };
                newArray = null;
              } else {
                newArray = [];
              }

              if (stack.length > 0 && newArray !== null) {
                stack[stack.length - 1].data[currentKey!] = newArray;
              }
              stack.push({ type: 'array', data: newArray, key: currentKey });
              this.log.debug(`[DEBUG] startArray. Current stack depth: ${stack.length}, currentKey: ${currentKey}`);
              break;
            }

            case 'keyValue':
              currentKey = token.value;
              this.log.debug(`[DEBUG] keyValue: ${currentKey}`);
              break;

            case 'stringValue':
            case 'numberValue':
            case 'trueValue':
            case 'falseValue':
            case 'nullValue': {
              if (stack.length === 0) break;
              const parent = stack[stack.length - 1];

              if (stack.length === 1 && parent.type === 'object') {
                await this._updateSessionMetadata(sessionMetadataCollection, { [currentKey!]: token.value });
                this.log.debug(`[DEBUG] Updated metadata: ${currentKey!} = ${token.value}`);
              } else if (parent.data) {
                if (parent.type === 'array') {
                  parent.data.push(token.value);
                } else {
                  parent.data[currentKey!] = token.value;
                }
                this.log.debug(`[DEBUG] Value added to data structure. Current key: ${currentKey!}, value: ${token.value}`);
              }
              break;
            }

            case 'endObject': {
              if (stack.length === 0) break;
              const finishedNode = stack.pop()!;

              if (stack.length === 1) {
                await this._updateSessionMetadata(sessionMetadataCollection, { [finishedNode.key!]: finishedNode.data });
                this.log.debug(`[DEBUG] Finished top-level object: ${finishedNode.key!}`);
              } else if (stack.length > 1) {
                const parent = stack[stack.length - 1];
                if (parent.type === 'array' && activeStreams[parent.key!]) {
                  const stream = activeStreams[parent.key!];
                  stream.buffer.push(finishedNode.data);
                  this.log.debug(`[DEBUG] Pushed object to stream buffer. Stream: ${parent.key!}, buffer size: ${stream.buffer.length}. Data: ${JSON.stringify(finishedNode.data)}`);

                  // Check for indexable fields in the current object and add to collectionIndexesToCreate
                  if (Object.keys(this.indexes).length > 0) {
                    for (const indexField of Object.keys(this.indexes)) {
                      const currentCollectionIndexes = this.collectionIndexesToCreate.get(parent.key!) || {};
                      if (currentCollectionIndexes[indexField]) {
                        continue;
                      }
                      if (finishedNode.data && finishedNode.data.hasOwnProperty(indexField)) {
                        currentCollectionIndexes[indexField] = this.indexes[indexField];
                        this.collectionIndexesToCreate.set(parent.key!, currentCollectionIndexes);
                        this.log.debug(`[DEBUG] Identified index field '${indexField}' for collection '${parent.key!}'. Current indexes for '${parent.key!}': ${JSON.stringify(this.collectionIndexesToCreate.get(parent.key!))}`);
                      }
                    }
                  }

                  if (stream.buffer.length >= this.BATCH_SIZE) {
                    await this._insertDocuments(stream.collection, stream.buffer);
                    stream.total += stream.buffer.length;
                    this.log.info(`[INFO] Inserted batch into '${stream.collection.collectionName}'. Total: ${stream.total}`);
                    stream.buffer = [];
                  }
                }
              }
              this.log.debug(`[DEBUG] endObject. Current stack depth: ${stack.length}`);
              break;
            }

            case 'endArray': {
              if (stack.length === 0) break;
              const finishedNode = stack.pop()!;

              if (activeStreams[finishedNode.key!]) {
                const stream = activeStreams[finishedNode.key!];
                if (stream.buffer.length > 0) {
                  await this._insertDocuments(stream.collection, stream.buffer);
                  stream.total += stream.buffer.length;
                  stream.buffer = [];
                }
                this.log.info(`[SUCCESS] Finished array '${finishedNode.key!}'. Total documents: ${stream.total}`);
              } else if (stack.length === 1) {
                await this._updateSessionMetadata(sessionMetadataCollection, { [finishedNode.key!]: finishedNode.data });
                this.log.debug(`[DEBUG] Finished top-level array (metadata): ${finishedNode.key!}`);
              }
              this.log.debug(`[DEBUG] endArray. Current stack depth: ${stack.length}`);
              break;
            }
          }
          callback();
        }
      });

      // --- 5. Set up the Pipeline and Wait for Completion ---
      fileStream.pipe(jsonParser).pipe(tokenProcessor);

      await new Promise<void>((resolve, reject) => {
        tokenProcessor.on('finish', resolve);
        tokenProcessor.on('error', reject);
        jsonParser.on('error', (err) => {
          if (err.message.includes('Unexpected') || err.message.includes('Parser cannot parse input')) {
            reject(new InvalidJsonError(`The provided file is not a valid JSON file: ${err.message}`));
          } else {
            reject(err);
          }
        });
        fileStream.on('error', reject);
      });

      // --- 6. Create Indexes ---
      for (const collectionName of Object.keys(createdCollectionsMap)) {
        const collection = sessionDb.collection(collectionName);
        const indexesToApply = this.collectionIndexesToCreate.get(collectionName);
        this.log.debug(`[DEBUG] For collection '${collectionName}', indexesToApply: ${JSON.stringify(indexesToApply)}`);
        if (indexesToApply) {
          await this._createIndexes(collection, indexesToApply);
          indexesCreated[collectionName] = indexesToApply;
        }
      }

      // --- 7. Finalize Central Log ---
      const finalLogUpdate = {
        status: 'complete',
        completedAt: new Date(),
        collectionsCreated: Object.keys(createdCollectionsMap)
      };
      if (importSessionId !== null) {
        await centralLogCollection!.updateOne({ _id: new ObjectId(importSessionId) as ObjectId }, { $set: finalLogUpdate });
      }
      this.log.info(`[SUCCESS] Finalized log entry for session ${importSessionId}.`);

      this.log.info('\n--- ✅ Data Loading Complete ---');
      return { importSessionId, databaseName: importSessionId, collections: createdCollectionsMap, indexesCreated };

    } catch (err: any) {
      this.log.error('\n[FATAL] An error occurred during the process:', err);
      if (centralLogCollection && importSessionId !== null) {
        await centralLogCollection.updateOne({ _id: new ObjectId(importSessionId) as ObjectId }, { $set: { status: 'failed', error: err.message, failedAt: new Date() } });
      }
      throw err;
    } finally {
      if (this.mainClient) {
        await this.mainClient.close();
        this.log.info('MongoDB connection closed.');
      }
    }
  }
} 