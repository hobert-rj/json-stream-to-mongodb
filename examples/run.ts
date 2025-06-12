import { JsonStreamProcessor } from '../src/index';
import * as path from 'path';

// --- How to use the class ---
async function main() {
  // Create an instance of the processor with an index configuration.
  const processor = new JsonStreamProcessor({
    // Define indexes: { fieldName: type }.
    // Type can be 1 for ascending, -1 for descending, or "text" for text search.
    indexes: {
      "searchTerm": "text",      // Create a text index for searching.
    },
    logLevel: 'info', // Example: Set log level to debug
    mongoUrl: 'mongodb://localhost:27018' // Mandatory: MongoDB connection URL
  });

  try {
    // Path to the example JSON file.
    const filePath = path.join(__dirname, 'report.json');

    // Call the processFile method with the path to your file.
    const { databaseName, collections, importSessionId, indexesCreated } = await processor.processFile(filePath);

    console.log('\n--- Script finished successfully ---');
    console.log('Import Session Database:', databaseName);
    console.log('Collections created in this run:', Object.keys(collections));
    console.log('Import Session ID:', importSessionId);
    console.log('Indexes created:', indexesCreated);
  } catch (error) {
    console.error('\n--- Script terminated with an error ---');
  }
}

main(); 