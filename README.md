# json-stream-to-mongodb

Stream large JSON files into MongoDB in batches without loading the whole file into memory.

## Overview

`json-stream-to-mongodb` is a TypeScript library for importing large JSON files into MongoDB with bounded memory usage. It parses the file as a stream and writes top-level array properties into their own collections, in batches, inside a new MongoDB database created for each import session. Non-array top-level properties are stored in a metadata collection, and an import log tracks each session in a central database.

## Features

- **Streaming parser** — reads the file with `stream-json`, so memory use does not grow with file size.
- **Dynamic collections** — each top-level JSON array property becomes a collection named after the property.
- **Metadata collection** — top-level non-array properties are stored in a metadata collection inside the session database.
- **Batch inserts** — documents are inserted in configurable batches (`BATCH_SIZE`, default `10000`).
- **Indexes** — optional index definitions (`1`, `-1`, `'text'`) are created after the collections are loaded, for fields that actually appear in the collection's documents.
- **Import log** — each run is recorded in a central database with `in_progress`, `complete`, or `failed` status, timestamps, and the names of created collections.
- **Typed errors** — malformed JSON throws `InvalidJsonError`; file-system and MongoDB errors are re-thrown unchanged.
- **Logging** — verbosity controlled with `logLevel` (`silent`, `error`, `warn`, `info`, `debug`).

## Installation

The package is published on npm as `json-stream-to-mongodb`.

```bash
npm install json-stream-to-mongodb
```

`mongodb` (^6.0.0) and `stream-json` (^1.9.1) are peer dependencies (installed automatically by npm 7+).

To build from source:

```bash
git clone https://github.com/hobert-rj/json-stream-to-mongodb.git
cd json-stream-to-mongodb
npm install
npm run build
```

## Expected JSON shape

The root of the file must be a JSON object. Each top-level property whose value is an array is streamed into a collection with that property's name; the items in those arrays should be JSON objects. Every other top-level property (strings, numbers, booleans, nested objects, etc.) is written to the metadata collection. Nested objects and arrays inside array items are stored as embedded values.

```json
{
  "reportName": "Daily Sales",
  "generatedAt": "2025-06-12",
  "users": [
    { "id": 1, "name": "Alice", "addresses": [{ "city": "Paris" }] },
    { "id": 2, "name": "Bob" }
  ],
  "products": [
    { "sku": "A123", "name": "Product A", "price": 100 }
  ]
}
```

With the example above, the import produces:

- collection `users` with two documents
- collection `products` with one document
- metadata collection containing `reportName` and `generatedAt`

## Usage

```ts
import { JsonStreamProcessor } from 'json-stream-to-mongodb';
import * as path from 'path';

async function main() {
  const processor = new JsonStreamProcessor({
    mongoUrl: 'mongodb://localhost:27017',
    // Indexes to create after collections are loaded.
    // Values: 1 (ascending), -1 (descending), or 'text'.
    indexes: {
      productName: 1,
      category: -1,
      description: 'text',
    },
    logLevel: 'info', // 'silent' | 'error' | 'warn' | 'info' | 'debug'
  });

  try {
    const { databaseName, collections, importSessionId, indexesCreated } =
      await processor.processFile(path.join(__dirname, 'examples', 'report.json'));

    console.log('Import session ID:', importSessionId);
    console.log('Session database:', databaseName);
    console.log('Collections created:', Object.keys(collections));
    console.log('Indexes created:', indexesCreated);
  } catch (error) {
    console.error('Import failed:', error);
  }
}

main();
```

`processFile` returns:

```ts
interface ProcessFileResult {
  databaseName: string; // database created for this session (same as importSessionId)
  collections: { [name: string]: string };
  importSessionId: string;
  indexesCreated: {
    [collectionName: string]: { [fieldName: string]: 1 | -1 | 'text' };
  };
}
```

## How it works

1. Connects to MongoDB and inserts an `in_progress` log entry into `centralLogDbName` (`dynamic_json_imports` by default). The string form of that entry's `_id` becomes the `importSessionId`.
2. Creates a new database named after `importSessionId` and a metadata collection inside it.
3. Streams the JSON file token by token via `stream-json`.
   - When a top-level array starts, a collection with the property's name is registered and its objects are buffered.
   - When the buffer reaches `BATCH_SIZE`, documents are inserted with `insertMany(..., { ordered: false })`.
   - Remaining buffered documents are inserted when the array ends.
   - Duplicate-key errors (`11000`) are logged as warnings and do not abort the import.
   - Top-level non-array values are upserted into the metadata collection.
4. After the stream ends, creates each requested index on every collection where the indexed field was found in at least one document.
5. Updates the import log entry to `complete` with `completedAt` and `collectionsCreated`.
6. Closes the MongoDB client in a `finally` block. If any error occurs, the log entry is updated to `failed` with the error message and the error is re-thrown.

## Options

| Option | Type | Default | Description |
|---|---|---|---|
| `mongoUrl` | `string` | — (required) | MongoDB connection URL. |
| `centralLogDbName` | `string` | `'dynamic_json_imports'` | Database that holds the import log. |
| `metadataCollectionName` | `string` | `'_reportMetadata'` | Metadata collection name inside each session database; also the collection name used for the import log. |
| `BATCH_SIZE` | `number` | `10000` | Number of documents per insert batch. |
| `indexes` | `{ [field: string]: 1 \| -1 \| 'text' }` | `{}` | Indexes to create on collections loaded from top-level arrays. |
| `logLevel` | `'silent' \| 'error' \| 'warn' \| 'info' \| 'debug'` | `'info'` | Console log verbosity. |

## Error handling

- **`InvalidJsonError`** (exported, extends `Error`, `name === 'InvalidJsonError'`) is thrown when the parser reports invalid JSON.
- File-system errors (for example `ENOENT` for a missing file) and MongoDB errors are re-thrown unchanged.
- On any failure after the log entry has been created, the import log entry is marked `failed` with the error message.

Wrap `processFile` in `try/catch` to handle these cases.

## Running the example

`examples/run.ts` imports `examples/report.json` into a MongoDB instance at `mongodb://localhost:27018` (edit `mongoUrl` in the file if your instance runs elsewhere):

```bash
npm install
npx ts-node examples/run.ts
```

## Testing

```bash
npm test
```

- Unit tests (`test/unit/`) cover option handling, batch insertion, metadata updates, and index creation with mocked collections.
- Integration tests (`test/integration/`) start an in-memory MongoDB via `mongodb-memory-server` (downloaded on first run), import a sample file, verify collections/metadata/indexes, and check the failure paths (`ENOENT` and invalid JSON). No external MongoDB is required for tests.

## Limitations

- The root JSON value must be an object, and items in top-level arrays should be JSON objects; other shapes are not supported as collection data.
- Each import creates a new database named by the session id; there is no cleanup or retention policy for old import databases.
- Indexes are only requested for fields observed in imported documents; they are not created for fields that never appear.
- Library only — there is no CLI, no document transformation hook, and no custom `_id` generation.

## License

ISC
