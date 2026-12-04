// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module factory_history_tb;
  import uvm_pkg::*;
  `include "uvm_macros.svh"
  class payload extends uvm_object;
    `uvm_object_utils(payload)
    function new(string name="payload"); super.new(name); endfunction
  endclass
  class general_payload extends payload;
    `uvm_object_utils(general_payload)
    function new(string name="general_payload"); super.new(name); endfunction
  endclass
  class exact_payload extends payload;
    `uvm_object_utils(exact_payload)
    function new(string name="exact_payload"); super.new(name); endfunction
  endclass
  class custom_wrapper extends uvm_object_wrapper;
    string type_name = "custom_wrapper";
    virtual function string get_type_name();
      return type_name;
    endfunction
    virtual function uvm_object create_object(string name="");
      exact_payload obj;
      if (name == "wrapper_drop")
        return null;
      obj = new(name);
      return obj;
    endfunction
  endclass
  class custom_factory extends uvm_default_factory;
    virtual function uvm_object create_object_by_type(uvm_object_wrapper requested_type,
        string parent_inst_path="", string name="");
      uvm_object created;
      exact_payload direct_object;
      if (name == "drop")
        return null;
      if (name == "direct") begin
        direct_object = new(name);
        return direct_object;
      end
      created = super.create_object_by_type(requested_type, parent_inst_path, name);
      return created;
    endfunction
  endclass
  class factory_test extends uvm_test;
    `uvm_component_utils(factory_test)
    function new(string name, uvm_component parent); super.new(name,parent); endfunction
    virtual function void build_phase(uvm_phase phase);
      payload::type_id::set_type_override(general_payload::get_type());
      payload::type_id::set_inst_override(exact_payload::get_type(), "exact", this);
      if ($test$plusargs("WAVE_FACTORY_SCOPE")) begin
        payload::type_id::set_inst_override(general_payload::get_type(), "general", this);
        payload::type_id::set_inst_override(general_payload::get_type(), "oth?r", this);
      end
    endfunction
    virtual task run_phase(uvm_phase phase);
      payload first, second, third;
      phase.raise_objection(this);
      #1 first=payload::type_id::create("general",this);
      #1 second=payload::type_id::create("exact",this);
      #1 third=payload::type_id::create("other",this);
      if (first.get_type_name() != "general_payload" || second.get_type_name() != "exact_payload" ||
          third.get_type_name() != "general_payload") $fatal(1,"Unexpected override");
      if ($test$plusargs("WAVE_FACTORY_NULL")) begin
        uvm_factory factory = uvm_factory::get();
        uvm_object missing_object;
        uvm_component missing_component;
        #1;
        missing_object = factory.create_object_by_name("unregistered_object", get_full_name(), "missing_object");
        missing_component = factory.create_component_by_name("unregistered_component", get_full_name(), "missing_component", this);
        if (missing_object != null || missing_component != null)
          $fatal(1, "Expected null from both factory calls");
        #1;
      end
      if ($test$plusargs("WAVE_CUSTOM_FACTORY")) begin
        custom_factory custom = new;
        uvm_coreservice_t service = uvm_coreservice_t::get();
        uvm_factory original = service.get_factory();
        uvm_factory factory;
        uvm_object delegated, direct, dropped;
        service.set_factory(custom);
        factory = service.get_factory();
        custom.set_type_override_by_type(payload::get_type(),general_payload::get_type());
        #1 delegated = factory.create_object_by_type(payload::get_type(),get_full_name(),"delegated");
        #1 direct = factory.create_object_by_type(payload::get_type(),get_full_name(),"direct");
        #1 dropped = factory.create_object_by_type(payload::get_type(),get_full_name(),"drop");
        if (delegated == null || delegated.get_type_name() != "general_payload" ||
            direct == null || direct.get_type_name() != "exact_payload" || dropped != null)
          $fatal(1, "Unexpected custom factory result");
        service.set_factory(original);
        #1;
      end
      if ($test$plusargs("WAVE_FACTORY_WRAPPER")) begin
        custom_wrapper proxy = new;
        uvm_factory factory = uvm_factory::get();
        uvm_object returned, dropped, named;
        factory.register(proxy);
        #1 returned = factory.create_object_by_type(proxy,get_full_name(),"wrapper_direct");
        #1 dropped = factory.create_object_by_type(proxy,get_full_name(),"wrapper_drop");
        #1 named = factory.create_object_by_name("custom_wrapper",get_full_name(),"wrapper_drop");
        if (returned == null || returned.get_type_name() != "exact_payload" || dropped != null || named != null)
          $fatal(1, "Unexpected wrapper result");
        #1;
      end
      phase.drop_objection(this);
    endtask
  endclass
  bit marker;
  always #1 marker = !marker;
  initial run_test("factory_test");
endmodule
