const mongoose = require('mongoose');
const uri = 'mongodb+srv://bibhu2022_db_user:uVsEytQAOfiPnvDe@cluster0.hzns7wq.mongodb.net/archify';
mongoose.connect(uri).then(async () => {
  const invs = await mongoose.connection.collection('invoices').find().sort({ _id: -1 }).limit(1).toArray();
  console.log('Latest invoice:');
  console.log(JSON.stringify(invs[0], null, 2));
  process.exit(0);
}).catch(err => {
  console.error(err);
  process.exit(1);
});
