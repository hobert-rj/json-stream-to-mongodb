import { MongoClient } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import * as fs from 'fs';
import * as path from 'path';
import { JsonStreamProcessor } from '../../src/index';

describe('JsonStreamProcessor Integration Tests', () => {
  let mongoServer: MongoMemoryServer;
  let client: MongoClient;
  let processor: JsonStreamProcessor;
  let mongoUri: string;

  // Before all tests, start the in-memory MongoDB server
  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    mongoUri = mongoServer.getUri();
    client = new MongoClient(mongoUri);
    await client.connect();
    console.log(`MongoDB Memory Server started at: ${mongoUri}`);

    processor = new JsonStreamProcessor({
      mongoUrl: mongoUri,
      logLevel: 'debug',
      indexes: { "searchTerm": "text" }
    });
  });

  // After each test, clean up the database
  afterEach(async () => {
    const db = client.db();
    await db.dropDatabase();
    console.log(`Database dropped.`);
  });

  // After all tests, stop the in-memory MongoDB server
  afterAll(async () => {
    await client.close();
    await mongoServer.stop();
    console.log(`MongoDB Memory Server stopped.`);
  });

  it('should process a JSON file and insert data into correct collections', async () => {
    // Create a dummy JSON file for testing
    const testFilePath = path.join(__dirname, 'test_report.json');
    const testJsonContent = {
      "metadata_test_1": "value A",
      "users": [
        { "id": 1, "name": "Test User 1", "searchTerm": "test data 1", "addresses": [{"street": "123 Main St"}] },
        { "id": 2, "name": "Test User 2", "searchTerm": "test data 2" }
      ],
      "products": [
        { "sku": "P001", "productName": "Test Product A" },
        { "sku": "P002", "productName": "Test Product B" }
      ]
    };
    fs.writeFileSync(testFilePath, JSON.stringify(testJsonContent, null, 2));

    // Process the dummy file
    const { importSessionId, databaseName, collections } = await processor.processFile(testFilePath);

    expect(importSessionId).toBeDefined();
    expect(databaseName).toBe(importSessionId);
    expect(Object.keys(collections)).toEqual(expect.arrayContaining(['users', 'products']));

    // Verify data in the 'users' collection
    const usersCollection = client.db(databaseName).collection('users');
    const users = await usersCollection.find({}).toArray();
    expect(users.length).toBe(2);
    expect(users[0]).toMatchObject({ id: "1", name: 'Test User 1', searchTerm: 'test data 1', addresses: [{street: "123 Main St"}] });
    expect(users[1]).toMatchObject({ id: "2", name: 'Test User 2', searchTerm: 'test data 2' });

    // Verify data in the 'products' collection
    const productsCollection = client.db(databaseName).collection('products');
    const products = await productsCollection.find({}).toArray();
    expect(products.length).toBe(2);
    expect(products[0]).toMatchObject({ sku: 'P001', productName: 'Test Product A' });
    expect(products[1]).toMatchObject({ sku: 'P002', productName: 'Test Product B' });

    // Verify metadata collection
    const metadataCollection = client.db(databaseName).collection(processor['metadataCollectionName']);
    const metadata = await metadataCollection.findOne({ _id: 'metadata' as any });
    expect(metadata).toMatchObject({
      _id: 'metadata',
      metadata_test_1: 'value A',
    });

    // Verify index creation on 'users' but not 'products'
    const usersIndexes = await usersCollection.indexes();
    const productsIndexes = await productsCollection.indexes();

    console.log('Users Collection Indexes:', JSON.stringify(usersIndexes, null, 2));
    console.log('Products Collection Indexes:', JSON.stringify(productsIndexes, null, 2));

    const hasSearchTermIndexUsers = usersIndexes.some(index => 
      index.name === 'searchTerm_text'
    );
    expect(hasSearchTermIndexUsers).toBe(true);

    const hasSearchTermIndexProducts = productsIndexes.some(index => 
      Object.keys(index.key).includes('searchTerm')
    );
    expect(hasSearchTermIndexProducts).toBe(false);

    // Clean up the dummy file
    fs.unlinkSync(testFilePath);
  });

  it('should handle file read errors and update central log status', async () => {
    const nonExistentFilePath = path.join(__dirname, 'non_existent_file.json');
    let caughtError: any;

    try {
      await processor.processFile(nonExistentFilePath);
    } catch (error) {
      caughtError = error;
    }

    expect(caughtError).toBeDefined();
    expect(caughtError.message).toContain('ENOENT');

    // Verify that a log entry was created (even if it failed)
    const centralLogDb = client.db(processor['centralLogDbName']);
    const centralLogCollection = centralLogDb.collection(processor['metadataCollectionName']);

    // Fetch the last inserted log entry (assuming it's the most recent one for this test run)
    const logEntries = await centralLogCollection.find({}).sort({ startedAt: -1 }).limit(1).toArray();
    expect(logEntries.length).toBe(1);
    const failedLogEntry = logEntries[0];

    expect(failedLogEntry.status).toBe('failed');
    expect(failedLogEntry.error).toBeDefined();
    expect(failedLogEntry.error).toContain('ENOENT');
    expect(failedLogEntry.failedAt).toBeDefined();
  });
}); 