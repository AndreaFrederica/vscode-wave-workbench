// SPDX-License-Identifier: MPL-2.0

module vcs_collection_escaped_keys_tb;
  timeunit 1ns;
  timeprecision 1ns;
  class entry;
    int count;
    string title;
    function new(int count, string title);
      this.count = count;
      this.title = title;
    endfunction
  endclass
  entry slots[string];
  bit marker;
  initial begin
    slots["a\"b"] = new(2, "quote");
    slots["c\\d"] = new(3, "slash");
    #3;
    slots["a\"b"].count = 8;
    slots["a\"b"].count = 9;
    slots.delete("a\"b");
    slots["c\\d"].title = "updated";
    marker = 1;
    #2;
    slots["a\"b"] = new(25, "again");
    marker = 0;
    #2 $finish;
  end
endmodule
