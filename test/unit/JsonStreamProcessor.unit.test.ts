import { Collection } from 'mongodb';
import { JsonStreamProcessor } from '../../src/index';

describe('JsonStreamProcessor Unit Tests', () => {
  let processor: JsonStreamProcessor;
  let mockLog: any;

  beforeEach(() => {
    // Reset mocks before each test
    processor = new JsonStreamProcessor({
      mongoUrl: 'mongodb://localhost:27017/testdb',
      logLevel: 'warn',
    });
    mockLog = {
      error: jest.fn(),
      warn: jest.fn(),
      info: jest.fn(),
      debug: jest.fn(),
    };
    (processor as any)['log'] = mockLog;
  });

  it('should initialize with provided options', () => {
    const options = {
      mongoUrl: 'mongodb://localhost:27018/mytest',
      centralLogDbName: 'custom_log',
      BATCH_SIZE: 500,
      logLevel: 'debug' as 'debug',
    };
    const customProcessor = new JsonStreamProcessor(options);

    expect(customProcessor['mongoUrl']).toBe(options.mongoUrl);
    expect(customProcessor['centralLogDbName']).toBe(options.centralLogDbName);
    expect(customProcessor['BATCH_SIZE']).toBe(options.BATCH_SIZE);
    // You might need to cast to any or create a specific testable interface for private properties
    expect(customProcessor['logLevel']).toBe(options.logLevel);
  });

  it('should log a warning when logLevel is warn and an appropriate event occurs', async () => {
    const mockError = new Error('Duplicate key');
    (mockError as any).code = 11000;
    const mockInsertMany = jest.fn().mockRejectedValue(mockError);
    const mockCollection = { insertMany: mockInsertMany, collectionName: 'testCollection' } as unknown as Collection;
    const docs = [{ name: 'test' }];

    await (processor as any)._insertDocuments(mockCollection, docs);
    expect(mockLog.warn).toHaveBeenCalledWith(`[WARN] Duplicate key error during batch insert into testCollection. Some documents were likely duplicates and were skipped.`);

    expect(mockLog.info).not.toHaveBeenCalled();
    expect(mockLog.debug).not.toHaveBeenCalled();
    expect(mockLog.error).not.toHaveBeenCalled();
  });

  describe('_insertDocuments', () => {
    let mockCollection: Collection;

    beforeEach(() => {
      mockCollection = {
        insertMany: jest.fn(),
      } as unknown as Collection;
    });

    it('should not insert if collection is null or docs are empty', async () => {
      await (processor as any)._insertDocuments(null, [{}] as any[]);
      expect(mockLog.warn).not.toHaveBeenCalled();
      expect(mockLog.error).not.toHaveBeenCalled();
      await (processor as any)._insertDocuments(mockCollection, []);
      expect(mockLog.warn).not.toHaveBeenCalled();
      expect(mockLog.error).not.toHaveBeenCalled();
    });

    it('should insert documents successfully', async () => {
      const docs = [{ name: 'test' }];
      await (processor as any)._insertDocuments(mockCollection, docs);
      expect(mockCollection.insertMany).toHaveBeenCalledWith(docs, { ordered: false });
      expect(mockLog.info).not.toHaveBeenCalled(); // Insertions are usually debug or silent
    });

    it('should log a warning for duplicate key error (code 11000)', async () => {
      const mockError = new Error('E11000 duplicate key error');
      (mockError as any).code = 11000;
      (mockCollection.insertMany as jest.Mock).mockRejectedValueOnce(mockError);
      const docs = [{ name: 'test' }];

      await (processor as any)._insertDocuments(mockCollection, docs);
      expect(mockLog.warn).toHaveBeenCalledWith(`[WARN] Duplicate key error during batch insert into undefined. Some documents were likely duplicates and were skipped.`);
    });

    it('should log an error for other insertion errors', async () => {
      const mockError = new Error('Other error');
      (mockCollection.insertMany as jest.Mock).mockRejectedValueOnce(mockError);
      const docs = [{ name: 'test' }];

      await expect((processor as any)._insertDocuments(mockCollection, docs)).rejects.toThrow(mockError);
      expect(mockLog.error).toHaveBeenCalledWith(`[ERROR] Error inserting documents into undefined:`, mockError);
    });
  });

  describe('_updateSessionMetadata', () => {
    let mockCollection: Collection;

    beforeEach(() => {
      mockCollection = {
        updateOne: jest.fn(),
      } as unknown as Collection;
    });

    it('should not update if collection is null', async () => {
      const metadata = { status: 'completed' };
      await (processor as any)._updateSessionMetadata(null, metadata);
      expect(mockCollection.updateOne).not.toHaveBeenCalled();
    });

    it('should update session metadata successfully', async () => {
      const sessionId = 'testSessionId';
      const metadata = { status: 'completed' };
      await (processor as any)._updateSessionMetadata(mockCollection, metadata);
      expect(mockCollection.updateOne).toHaveBeenCalledWith(
        { _id: 'metadata' as any },
        { $set: metadata },
        { upsert: true }
      );
    });

    it('should log an error if updating metadata fails', async () => {
      const sessionId = 'testSessionId';
      const metadata = { status: 'completed' };
      const mockError = new Error('Update failed');
      (mockCollection.updateOne as jest.Mock).mockRejectedValueOnce(mockError);

      await (processor as any)._updateSessionMetadata(mockCollection, metadata);

      expect(mockLog.error).toHaveBeenCalledWith('[ERROR] Failed to update session metadata:', mockError);
    });
  });

  describe('_createIndexes', () => {
    let mockCollection: Collection;

    beforeEach(() => {
      mockCollection = {
        createIndex: jest.fn(),
        collectionName: 'testCollection',
      } as unknown as Collection;
    });

    it('should not create indexes if collection is null', async () => {
      const indexesToApply = { "testField": 1 };
      await (processor as any)._createIndexes(null, indexesToApply);
      expect(mockLog.debug).toHaveBeenCalledWith(`[DEBUG] Skipping index creation as collection is null.`);
    });

    it('should not create indexes if indexesToApply is null, undefined, or empty', async () => {
      await (processor as any)._createIndexes(mockCollection, null);
      expect(mockLog.debug).toHaveBeenCalledWith(`[DEBUG] Skipping index creation for collection 'testCollection' as no relevant indexes were identified.`);
      mockLog.debug.mockClear();
      await (processor as any)._createIndexes(mockCollection, undefined);
      expect(mockLog.debug).toHaveBeenCalledWith(`[DEBUG] Skipping index creation for collection 'testCollection' as no relevant indexes were identified.`);
      mockLog.debug.mockClear();
      await (processor as any)._createIndexes(mockCollection, {});
      expect(mockLog.debug).toHaveBeenCalledWith(`[DEBUG] Skipping index creation for collection 'testCollection' as no relevant indexes were identified.`);
    });

    it('should create indexes successfully', async () => {
      const indexesToApply = { "testField": "text" };
      await (processor as any)._createIndexes(mockCollection, indexesToApply);
      expect(mockCollection.createIndex).toHaveBeenCalledWith({ ["testField"]: "text" });
      expect(mockLog.info).toHaveBeenCalledWith(`[INFO] Creating indexes for collection 'testCollection'...`);
      expect(mockLog.info).toHaveBeenCalledWith(`  - Index created on field 'testField' with type 'text'.`);
    });

    it('should log an error if index creation fails', async () => {
      const mockError = new Error('Index creation failed');
      (mockCollection.createIndex as jest.Mock).mockRejectedValueOnce(mockError);
      const indexesToApply = { "testField": "text" };

      await (processor as any)._createIndexes(mockCollection, indexesToApply);

      expect(mockLog.error).toHaveBeenCalledWith('[ERROR] Failed to create index on field \'testField\' for collection \'testCollection\':', mockError);
    });
  });
});