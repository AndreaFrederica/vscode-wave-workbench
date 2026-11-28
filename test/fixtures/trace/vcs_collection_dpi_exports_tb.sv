// SPDX-License-Identifier: MPL-2.0

module vcs_collection_dpi_exports_tb;
  timeunit 1ns;
  timeprecision 1ns;
  int values[];
  collection_dpi_exporter exporter();
  collection_dpi_driver driver();

  initial begin
    values = new[1];
    values[0] = 10;
    #6 $finish;
  end
endmodule

module collection_dpi_exporter;
  timeunit 1ns;
  timeprecision 1ns;
  int values[];
  export "DPI-C" task update_remote_collection;
  export "DPI-C" function update_local_collection;

  task automatic update_remote_collection(input int value);
    $root.vcs_collection_dpi_exports_tb.values[0] = value;
    if ($root.vcs_collection_dpi_exports_tb.values[0] !== value)
      $fatal(1, "DPI task failed to update the remote collection");
  endtask

  function automatic int update_local_collection(input int value);
    values[0] = value;
    return values[0];
  endfunction

  initial begin
    values = new[1];
    values[0] = 20;
  end
endmodule

module collection_dpi_driver;
  timeunit 1ns;
  timeprecision 1ns;
  import "DPI-C" context task call_collection_export(input int use_function);
  import "DPI-C" context task write_collection_with_vpi();

  initial begin
    #2 call_collection_export(0);
    #1 call_collection_export(1);
    #1 write_collection_with_vpi();
    if ($root.vcs_collection_dpi_exports_tb.values[0] !== 122)
      $fatal(1, "C writer failed to update the collection");
  end
endmodule
