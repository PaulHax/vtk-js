#! /usr/bin/env node

var fs = require('fs');
var path = require('path');
var { program } = require('commander');
var xml2js = require('xml2js');

program.version('1.0.0')
  .option('-i, --input [file.xml]', 'Input file to convert')
  .option('-o, --output [file.json]', 'Destination file\n')
  .option('-p, --process [chemistry]', 'Name of post-processor to apply')
  .parse(process.argv);
const options = program.opts();

var parser = new xml2js.Parser();
fs.readFile(options.input, function (err, data) {
  parser.parseString(data, function (err, result) {
    var dataToWrite = result;
    if (options.process) {
      // The converters of this package are .cjs files, others can be .js files
      var converter = path.join(__dirname, options.process, 'post-process');
      var extension = fs.existsSync(converter + '.cjs') ? '.cjs' : '.js';
      var postProcessor = require(converter + extension);
      dataToWrite = postProcessor(result);
    }
    fs.writeFile(options.output, JSON.stringify(dataToWrite, null, 2), function(err) {
      if(err) {
        return console.log(err);
      }

      console.log("Success");
    });
  });
});
