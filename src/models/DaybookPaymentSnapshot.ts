import mongoose, { Schema, model } from 'mongoose';

// The Day Book's own permanent copy of each Collection Book payment. The _id is the
// payment's own _id. Deleting the payment (Delete / Delete All / Delete & Reset in the
// Deposit Ledger) never touches this copy, so the Day Book keeps what was collected.
const DaybookPaymentSnapshotSchema = new Schema(
  {
    accountNo: { type: String, required: true },
    amountPaid: { type: Number, required: true },
    paymentDate: { type: Date, required: true },
    paymentTime: { type: String },
    name: { type: String, default: '' },
    // Taken out of the Day Book by hand (e.g. test data), from the Collection Book popup.
    // Kept as a mark rather than deleted, so copying payments again never brings it back.
    removed: { type: Boolean, default: false },
    removedAt: { type: Date },
    removedBy: { type: String },
  },
  { timestamps: true }
);

DaybookPaymentSnapshotSchema.index({ paymentDate: 1 });

if (process.env.NODE_ENV !== 'production' && mongoose.models.DaybookPaymentSnapshot) {
  mongoose.deleteModel('DaybookPaymentSnapshot');
}

export default mongoose.models.DaybookPaymentSnapshot || model('DaybookPaymentSnapshot', DaybookPaymentSnapshotSchema);
