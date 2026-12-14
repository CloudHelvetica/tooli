/** Examples for the page, kept apart from logic.ts so the page doesn't load the XML parser. */

export const SAMPLE_CSV = `Order,Date,Customer,Product,Code,Quantity,Unit price,Paid
1001,2024-03-15,Ada Lovelace,Notebook,007,3,4.5,TRUE
1002,2024-03-16T09:30:00,Grace Hopper,"Pens, blue",012,10,1.2,FALSE
1003,2024-03-18,Alan Turing,Desk lamp,104,1,24.99,TRUE
1004,2024-03-21,Katherine Johnson,Stapler,233,2,7.25,
`;

/** A two-sheet workbook to explore the reader with. */
export const SAMPLE_JSON = `{
  "Orders": [
    { "Order": 1001, "Date": "2024-03-15", "Customer": "Ada Lovelace", "Product": "Notebook", "Code": "007", "Quantity": 3, "Unit price": 4.5, "Paid": true },
    { "Order": 1002, "Date": "2024-03-16T09:30:00", "Customer": "Grace Hopper", "Product": "Pens, blue", "Code": "012", "Quantity": 10, "Unit price": 1.2, "Paid": false },
    { "Order": 1003, "Date": "2024-03-18", "Customer": "Alan Turing", "Product": "Desk lamp", "Code": "104", "Quantity": 1, "Unit price": 24.99, "Paid": true },
    { "Order": 1004, "Date": "2024-03-21", "Customer": "Katherine Johnson", "Product": "Stapler", "Code": "233", "Quantity": 2, "Unit price": 7.25, "Paid": null }
  ],
  "Stock": [
    ["Product", "In stock", "Checked"],
    ["Notebook", 120, "2024-03-01"],
    ["Pens, blue", 900, "2024-03-02"],
    ["Desk lamp", 14, "2024-02-28T16:45:00"]
  ]
}`;
