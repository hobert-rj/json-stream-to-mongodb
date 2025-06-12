# JSON Stream to MongoDB

A TypeScript library for efficiently processing large JSON files and streaming their contents into MongoDB collections. This library is designed to handle large datasets by processing JSON in a streaming fashion, preventing memory overload, and organizing data into MongoDB databases and collections based on the JSON structure.

## Features

*   **Stream-based Processing**: Handles large JSON files without loading the entire content into memory.
*   **Dynamic Collection Creation**: Automatically creates MongoDB collections from top-level JSON arrays.
*   **Metadata Extraction**: Extracts non-array top-level JSON properties into a metadata collection.
*   **Configurable Indexes**: Supports defining indexes to be created on imported collections.
*   **Batch Insertion**: Inserts documents in configurable batches for optimized performance.
*   **Adjustable Logging**: Control log verbosity with configurable log levels for debugging or production use.

## Installation

To use `json-stream-to-mongodb` as a library in your own project, install it via npm. This single command installs both the library and its TypeScript type definitions:

```bash
npm install json-stream-to-mongodb
```

## Usage

The `JsonStreamProcessor` class is the core component of this library, designed to efficiently parse and import large JSON files into MongoDB. It handles the dynamic creation of databases and collections based on your JSON structure.

### Basic Example

Here's how to use `JsonStreamProcessor` to process a JSON file:

```typescript
import { JsonStreamProcessor } from 'json-stream-to-mongodb'; // Adjust import path if necessary based on your project setup
import * as path from 'path';

async function main() {
  // Initialize the processor with your MongoDB connection URL and other options.
  // The 'mongoUrl' is mandatory.
  const processor = new JsonStreamProcessor({
    mongoUrl: 'mongodb://localhost:27017', // Mandatory: MongoDB connection URL
    // Define indexes to be created on collections that are streamed from top-level JSON arrays.
    // Keys are field names, values are index types (e.g., 1 for ascending, -1 for descending, 'text' for text search).
    indexes: {
      "productName": 1,         // Example: Ascending index on 'productName'
      "category": -1,           // Example: Descending index on 'category'
      "description": "text",    // Example: Text index on 'description'
    },
    // Control the verbosity of log output. Useful for debugging (debug) or production (info, warn, error, silent).
    logLevel: 'info' // Options: 'silent', 'error', 'warn', 'info', 'debug'
  });

  try {
    // Specify the path to your JSON file.
    const filePath = path.join(__dirname, 'examples', 'report.json');
    
    // Process the file. This method streams the JSON, creates a new database,
    // and populates collections and metadata based on the JSON structure.
    const { databaseName, collections, importSessionId, indexesCreated } = await processor.processFile(filePath);

    console.log('\n--- Script finished successfully ---');
    console.log('Import Session ID:', importSessionId);
    console.log('Database created for this session:', databaseName);
    console.log('Collections created in this run:', Object.keys(collections));
    console.log('Indexes created in this run:', indexesCreated);
    console.log('Top-level non-array JSON properties are stored in the "_reportMetadata" collection within this database.');

  } catch (error) {
    console.error('\n--- Script terminated with an error ---', error);
  } finally {
    // It's good practice to ensure the MongoDB client is closed.
    // The processor automatically closes the connection upon completion or error.
  }
}

main();
```

### How JSON is Processed

When `processFile` is called, the library performs the following actions:

1.  **Dynamic Database Creation**: A new MongoDB database is created for each import session. The name of this database is a unique `importSessionId`, ensuring isolation for each import.
2.  **Top-Level Array to Collection**: If the JSON file contains top-level arrays (e.g., `{"users": [...], "products": [...]}`), each array will be streamed into its own dedicated MongoDB collection within the new session database. The collection name will be the key of the array (e.g., "users", "products").
3.  **Top-Level Properties to Metadata**: Any top-level JSON properties that are *not* arrays (e.g., `{"reportName": "Daily Sales", "date": "2023-10-26"}`) are stored in a special metadata collection within the session database. By default, this collection is named `_reportMetadata`.
4.  **Batch Insertion**: Documents are inserted into collections in configurable batches to optimize performance and manage memory usage for very large files.
5.  **Index Creation**: Any indexes defined in the `indexes` option will be created on the corresponding collections that are streamed from top-level arrays, once all documents for that collection have been inserted. The `processFile` method now also returns an `indexesCreated` object, detailing the indexes that were successfully applied to each collection.

### Error Handling

The `JsonStreamProcessor` throws specific errors for different failure scenarios:

*   **`InvalidJsonError`**: This custom error is thrown when the provided input file is not a valid JSON. It extends the built-in `Error` class and provides a clear indication that the file content is malformed.
*   **Other Errors**: File system errors (e.g., file not found - `ENOENT`) or MongoDB connection/operation errors will be re-thrown as standard `Error` objects by Node.js or the MongoDB driver.

It is recommended to wrap the `processFile` call in a `try-catch` block to gracefully handle these errors, as shown in the [Basic Example](#basic-example).

### Running the Example

To run the provided example (`examples/run.ts`):

1.  **Install dependencies**:
    ```bash
    npm install
    npm install --save-dev @types/stream-json ts-node
    ```
2.  **Execute the example**:
    ```bash
    npx ts-node examples/run.ts
    ```

## Configuration Options

The `JsonStreamProcessor` constructor accepts an `options` object with the following properties:

*   `mongoUrl: string` (Mandatory): The MongoDB connection URL. (e.g., `'mongodb://localhost:27017'`)
*   `centralLogDbName?: string`: Name of the database to log all import sessions. Defaults to `'dynamic_json_imports'`. 
*   `metadataCollectionName?: string`: Collection name for metadata inside each new database. Defaults to `'_reportMetadata'`. 
*   `BATCH_SIZE?: number`: Number of documents to insert in one go. Defaults to `10000`. 
*   `indexes?: { [key: string]: 1 | -1 | 'text' }`: An object defining indexes to create. Keys are field names, values are index types (e.g., `1` for ascending, `-1` for descending, or `'text'` for text search).
*   `logLevel?: 'silent' | 'error' | 'warn' | 'info' | 'debug'`: Controls the verbosity of log output. Defaults to `'info'`.

## Future Improvements

This section outlines potential enhancements for the library:

*   **Enhanced Error Handling and Reporting**: Implement more granular error classes and detailed reporting for batch insertion failures. Consider using event emitters for non-fatal streaming errors.
*   **Increased Configuration and Flexibility**: 
    *   Add support for document transformation callbacks.
    *   Allow custom `_id` generation logic.
    *   Provide options for more flexible JSON parsing (e.g., specific JSON paths).
    *   Expose more `MongoClient` connection options.
*   **Performance and Resource Management**: Implement explicit backpressure mechanisms in the `Writable` stream to prevent memory overload with very large files. Improve graceful shutdown procedures.
*   **Advanced Logging Integration**: Consider integrating a more robust logging framework like `winston` or `pino` for features like multiple transports, structured logging, and customizable formats.