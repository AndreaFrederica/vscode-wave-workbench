// SPDX-License-Identifier: MPL-2.0

module vcs_collection_statements_tb;
  timeunit 1ns;
  timeprecision 1ns;
  class carrier;
    int values[];
    string queue[$];
    function new();
      values = new[1];
      values[0] = 1;
      queue.push_back("first");
    endfunction
    function void change();
      values[0] = 7;
      values[0] = 9;
      queue.push_front("second");
      queue.delete(0);
    endfunction
  endclass
  carrier item;
  initial begin
    item = new();
    #3;
    item.change();
    item.values[0] <= 11;
    item.values[0] <= 14;
    #4 $finish;
  end
endmodule
