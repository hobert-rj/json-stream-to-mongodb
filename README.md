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

To use this library in your project, you'll need to install the dependencies. Make sure you have Node.js and npm installed.

```bash
npm install
# Also, ensure you have the correct types for stream-json:
npm install --save-dev @types/stream-json
```

## Usage

### Basic Example

Here's how to use `JsonStreamProcessor` to process a JSON file:

```typescript
import { JsonStreamProcessor } from './src/index';
import * as path from 'path';

async function main() {
  const processor = new JsonStreamProcessor({
    mongoUrl: 'mongodb://localhost:27018', // Mandatory: MongoDB connection URL
    indexes: {
      "searchTerm": "text",      // Example: Create a text index
    },
    logLevel: 'info' // Options: 'silent', 'error', 'warn', 'info', 'debug'
  });

  try {
    const filePath = path.join(__dirname, 'examples', 'report.json');
    const { databaseName, collections } = await processor.processFile(filePath);

    console.log('\n--- Script finished successfully ---');
    console.log('Import Session Database:', databaseName);
    console.log('Collections created in this run:', Object.keys(collections));
  } catch (error) {
    console.error('\n--- Script terminated with an error ---', error);
  }
}

main();
```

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